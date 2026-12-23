// One-off repair: recalculate grant expiries from starts_at + correct plan
// duration, restore cron-expired grants that are actually still active, and
// re-apply the Discord role to every active subscription.
//
//   node scripts/repair-grants.mjs          → dry run, prints changes only
//   node scripts/repair-grants.mjs --apply  → writes + executes the SQL, then restores roles
import { execSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const APPLY = process.argv.includes('--apply')

const envText = readFileSync(join(root, '.env'), 'utf8')
const token = (envText.match(/DISCORD_BOT_TOKEN=(.+)/) || [])[1]?.trim()
if (!token) { console.error('DISCORD_BOT_TOKEN not found in .env'); process.exit(1) }

const LIFETIME_EXPIRY = 4102444800
const UNIT_SECONDS = { hours: 3600, days: 86400, weeks: 604800 }
const addMonthsUtc = (ts, months) => {
  const d = new Date(ts * 1000); const day = d.getUTCDate()
  d.setUTCMonth(d.getUTCMonth() + months)
  if (d.getUTCDate() !== day) d.setUTCDate(0)
  return Math.floor(d.getTime() / 1000)
}
const resolvePlanDuration = (plan) => {
  const unit = String(plan.duration_unit || '').toLowerCase()
  const value = Number(plan.duration_value) || 0
  if (value >= 999) return { kind: 'lifetime' }
  if (value > 0) {
    if (unit === 'hours') return { kind: 'seconds', seconds: value * UNIT_SECONDS.hours }
    if (unit === 'days') return { kind: 'seconds', seconds: value * UNIT_SECONDS.days }
    if (unit === 'weeks') return { kind: 'seconds', seconds: value * UNIT_SECONDS.weeks }
    if (unit === 'months') return { kind: 'months', months: value }
    if (unit === 'years') return { kind: 'seconds', seconds: value * 365 * UNIT_SECONDS.days }
  }
  const label = String(plan.label || plan.plan_label || '')
  const m = label.match(/(\d+)\s*(hour|day|week|month|year)s?/i)
  if (m) {
    const n = parseInt(m[1], 10); const u = m[2].toLowerCase()
    if (u.startsWith('hour')) return { kind: 'seconds', seconds: n * UNIT_SECONDS.hours }
    if (u.startsWith('day')) return { kind: 'seconds', seconds: n * UNIT_SECONDS.days }
    if (u.startsWith('week')) return { kind: 'seconds', seconds: n * UNIT_SECONDS.weeks }
    if (u.startsWith('month')) return { kind: 'months', months: n }
    return { kind: 'seconds', seconds: n * 365 * UNIT_SECONDS.days }
  }
  if (/lifetime|permanent|perm\b|forever|never/i.test(label)) return { kind: 'lifetime' }
  if (value > 0) return { kind: 'seconds', seconds: value * UNIT_SECONDS.days }
  return { kind: 'invalid' }
}
const planExpiryAt = (plan, baseTs) => {
  const d = resolvePlanDuration(plan)
  if (d.kind === 'lifetime') return LIFETIME_EXPIRY
  if (d.kind === 'months') return addMonthsUtc(baseTs, d.months)
  if (d.kind === 'seconds') return baseTs + d.seconds
  return null
}

const d1 = (sql) => {
  const out = execSync(`npx wrangler d1 execute spofex --remote --json --command "${sql.replace(/"/g, '\\"')}"`, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const start = out.indexOf('[')
  return JSON.parse(out.slice(start))[0].results
}

const plans = Object.fromEntries(d1('SELECT id, label, duration_value, duration_unit FROM plans').map(p => [p.id, p]))
const grants = d1(`SELECT g.id, g.member_id, g.discord_user, g.product_name, g.plan_label, g.plan_id, g.starts_at, g.expires_at, g.revoked, g.disabled, g.removed_by, g.order_id FROM grants g ORDER BY g.id`)
const settings = Object.fromEntries(d1(`SELECT key, value FROM settings WHERE key IN ('discord_guild_id','discord_subscription_role_id')`).map(r => [r.key, r.value]))

const now = Math.floor(Date.now() / 1000)
const fmt = (ts) => ts >= LIFETIME_EXPIRY ? 'Never' : new Date(ts * 1000).toISOString().slice(0, 16).replace('T', ' ')

const updates = [] // {id, sql, desc}
const roleRestore = new Set()

for (const g of grants) {
  const plan = plans[g.plan_id]
  const who = g.discord_user || g.member_id
  const label = `${g.product_name || '?'} — ${g.plan_label || g.plan_id}`
  if (!plan) { console.log(`SKIP grant ${g.id} (${who} ${label}): plan ${g.plan_id} not found`); continue }

  const correct = planExpiryAt(plan, g.starts_at)
  if (correct == null) { console.log(`SKIP grant ${g.id} (${who} ${label}): plan has no duration`); continue }

  const cronExpired = g.revoked === 1 && !g.removed_by // expired naturally, not admin-removed
  const active = !g.revoked && !g.disabled && g.expires_at > now

  if (cronExpired) {
    if (correct > now) {
      updates.push({ id: g.id, sql: `UPDATE grants SET revoked = 0, expires_at = ${correct} WHERE id = ${g.id}`, desc: `RESTORE grant ${g.id} (${who} ${label}): was cron-expired, now active until ${fmt(correct)}` })
      if (!g.disabled) roleRestore.add(g.member_id)
    } else {
      console.log(`KEEP  grant ${g.id} (${who} ${label}): correctly ended ${fmt(g.expires_at)} → ${fmt(correct)}`)
    }
    continue
  }

  if (g.revoked) { console.log(`SKIP  grant ${g.id} (${who} ${label}): revoked by ${g.removed_by || 'system'} — not touching`); continue }

  if (g.expires_at !== correct) {
    updates.push({ id: g.id, sql: `UPDATE grants SET expires_at = ${correct} WHERE id = ${g.id}`, desc: `grant ${g.id} (${who} ${label}): ${fmt(g.expires_at)} → ${fmt(correct)}` })
  } else {
    console.log(`SAME  grant ${g.id} (${who} ${label}): ${fmt(g.expires_at)}`)
  }
  if (!g.disabled && correct > now) roleRestore.add(g.member_id)
  if (active) roleRestore.add(g.member_id) // ensure role even if expiry unchanged
}

console.log('\n=== CHANGES ===')
for (const u of updates) console.log(u.desc)
console.log(`\n${updates.length} update(s), ${roleRestore.size} member(s) need role check`)

if (!APPLY) { console.log('\nDry run — re-run with --apply to execute.'); process.exit(0) }

if (updates.length) {
  const file = join(root, 'scripts', '_repair_grants.sql')
  writeFileSync(file, updates.map(u => u.sql + ';').join('\n') + '\n')
  execSync(`npx wrangler d1 execute spofex --remote --file=./scripts/_repair_grants.sql`, { cwd: root, stdio: 'inherit' })
}

// Restore the subscription role for every member with an active grant
const guildId = settings.discord_guild_id
const roleId = settings.discord_subscription_role_id
if (guildId && roleId) {
  const activeGrants = d1(`SELECT DISTINCT member_id FROM grants WHERE revoked = 0 AND disabled = 0 AND expires_at > ${now}`)
  for (const { member_id } of activeGrants) {
    try {
      const res = await fetch(`https://discord.com/api/v10/guilds/${guildId}/members/${member_id}/roles/${roleId}`, {
        method: 'PUT',
        headers: { authorization: `Bot ${token}` },
      })
      console.log(`role ${res.ok ? 'OK' : 'FAIL ' + res.status} → ${member_id}`)
    } catch (e) { console.log(`role FAIL → ${member_id}: ${e.message}`) }
  }
} else {
  console.log('discord_guild_id or discord_subscription_role_id missing — skipped role restore')
}
console.log('Done.')
