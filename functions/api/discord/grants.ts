import type { Env } from '../../../types/env'
import { discordFetch, getDiscordSettings, updateOrderStatus, markOrderMessageCancelled } from './lib'
import { licenseConfigured, getCustomer, backendEligible } from '../license/client'
import { processBackendRevokes, revokeBackendProductAccess, resyncRoleForMember } from '../license/revoke'
import { timeLeftBreakdown } from './licensecard'

// ---------- Duration helpers ----------

const UNIT_SECONDS: Record<string, number> = {
  hours: 3600,
  days: 86400,
  weeks: 604800,
}

// Sentinel expiry for lifetime plans — treated as "Never expires" everywhere
// and effectively never reached by the expiry cron.
export const LIFETIME_EXPIRY = 4102444800 // 2100-01-01 UTC

const addMonthsUtc = (ts: number, months: number) => {
  const d = new Date(ts * 1000)
  const day = d.getUTCDate()
  d.setUTCMonth(d.getUTCMonth() + months)
  if (d.getUTCDate() !== day) d.setUTCDate(0) // clamp e.g. Jan 31 + 1mo
  return Math.floor(d.getTime() / 1000)
}

type DurationSpec =
  | { kind: 'seconds'; seconds: number }
  | { kind: 'months'; months: number }
  | { kind: 'lifetime' }
  | { kind: 'invalid' }

// Resolve a plan's duration. Explicit units win; 'custom'/unknown units fall
// back to parsing the plan label ("1 Week", "1 Month", "Lifetime", ...).
export const resolvePlanDuration = (plan: any): DurationSpec => {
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
    const n = parseInt(m[1], 10)
    const u = m[2].toLowerCase()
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

// Expiry timestamp (unix seconds) for a plan granted at baseTs.
// Returns null when the plan has no usable duration.
export const planExpiryAt = (plan: any, baseTs: number): number | null => {
  const d = resolvePlanDuration(plan)
  if (d.kind === 'lifetime') return LIFETIME_EXPIRY
  if (d.kind === 'months') return addMonthsUtc(baseTs, d.months)
  if (d.kind === 'seconds') return baseTs + d.seconds
  return null
}

export const isLifetimeExpiry = (ts?: number | null) => !!ts && ts >= LIFETIME_EXPIRY

// Map a plan's stored duration to seconds (legacy helper — label-aware now)
export const planDurationSeconds = (plan: any): number => {
  const d = resolvePlanDuration(plan)
  if (d.kind === 'lifetime') return LIFETIME_EXPIRY - Math.floor(Date.now() / 1000)
  if (d.kind === 'months') return 30 * UNIT_SECONDS.days * (d.months || 1)
  if (d.kind === 'seconds') return d.seconds
  return 0
}

// ---------- Core grant logic ----------

// Gives the subscription Discord role to a member and records/extends a grant.
// Never duplicates: an active grant for the same member+plan is extended.
export const grantAccess = async (
  env: Env,
  opts: { memberId: string; memberName?: string; planId: number; amount?: number; unit?: string; orderId?: string; skipRole?: boolean; actorId?: string; actorName?: string }
) => {
  const s = await getDiscordSettings(env)
  if (!s.guildId) return { ok: false, error: 'Discord server not configured' }
  if (!s.subscriptionRoleId) return { ok: false, error: 'Subscription role not configured — set it in admin settings' }

  const plan: any = await env.DB.prepare(
    'SELECT pl.*, p.name as product_name FROM plans pl JOIN products p ON pl.product_id = p.id WHERE pl.id = ?'
  ).bind(opts.planId).first()
  if (!plan) return { ok: false, error: 'Plan not found' }
  const roleId = s.subscriptionRoleId

  const now = Math.floor(Date.now() / 1000)
  let newExpiry: number | null
  if (opts.amount && opts.amount > 0) {
    newExpiry = now + Math.floor(opts.amount) * (UNIT_SECONDS[opts.unit || 'days'] || UNIT_SECONDS.days)
  } else {
    newExpiry = planExpiryAt(plan, now)
  }
  if (newExpiry == null) return { ok: false, error: 'Plan has no duration' }

  // Existing active grant for this member+plan? The role duration is the
  // LONGEST expiry, never the sum: a shorter/older purchase can't reduce or
  // stack on top of a longer active grant.
  const existing: any = await env.DB.prepare(
    `SELECT * FROM grants WHERE member_id = ? AND plan_id = ? AND revoked = 0 AND disabled = 0 AND expires_at > ? ORDER BY expires_at DESC LIMIT 1`
  ).bind(opts.memberId, opts.planId, now).first()

  const expiresAt = existing ? Math.max(existing.expires_at, newExpiry) : newExpiry

  let grantId: number | null = existing ? existing.id : null
  if (existing) {
    // Keep the FIRST order_id — the grant "belongs" to the order that created
    // it, so cancelling a later extending order can't revoke earlier access.
    await env.DB.prepare('UPDATE grants SET expires_at = ?, order_id = COALESCE(order_id, ?) WHERE id = ?')
      .bind(expiresAt, opts.orderId || null, existing.id).run()
  } else {
    const actor = opts.actorName || opts.actorId || null
    const ins = await env.DB.prepare(
      `INSERT INTO grants (member_id, discord_user, product_id, product_name, plan_id, plan_label, role_id, order_id, starts_at, expires_at, added_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(opts.memberId, opts.memberName || null, plan.product_id, plan.product_name, opts.planId, plan.label, roleId, opts.orderId || null, now, expiresAt, actor).run()
    grantId = Number((ins as any)?.meta?.last_row_id) || null
  }

  // Give the role (idempotent — Discord ignores duplicates).
  // skipRole: caller assigns it later via assignSubscriptionRole (fast interaction path)
  if (opts.skipRole) {
    return { ok: true, extended: !!existing, expiresAt, planLabel: plan.label, productName: plan.product_name, productId: plan.product_id, rolePending: true, grantId }
  }
  try {
    await discordFetch(env, `/guilds/${s.guildId}/members/${opts.memberId}/roles/${roleId}`, { method: 'PUT' })
  } catch (e) {
    return { ok: false, error: `Grant saved but role assignment failed: ${e}`, grantId }
  }

  return {
    ok: true,
    extended: !!existing,
    expiresAt,
    planLabel: plan.label,
    productName: plan.product_name,
    productId: plan.product_id,
    grantId,
  }
}

// Assign the subscription role to a member — used after a fast grant save.
export const assignSubscriptionRole = async (env: Env, memberId: string) => {
  const s = await getDiscordSettings(env)
  if (!s.guildId || !s.subscriptionRoleId) return { ok: false, error: 'Discord role not configured' }
  try {
    await discordFetch(env, `/guilds/${s.guildId}/members/${memberId}/roles/${s.subscriptionRoleId}`, { method: 'PUT' })
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

// Remove a grant and its role (only if no other active grant uses the same role)
export const revokeGrant = async (env: Env, grantId: number, actor?: { id?: string; name?: string }) => {
  const grant: any = await env.DB.prepare('SELECT * FROM grants WHERE id = ?').bind(grantId).first()
  if (!grant) return { ok: false, error: 'Grant not found' }
  if (grant.revoked) return { ok: true, already: true }

  const s = await getDiscordSettings(env)
  const actorName = actor?.name || actor?.id || null
  await env.DB.prepare('UPDATE grants SET revoked = 1, removed_by = ?, removed_at = unixepoch() WHERE id = ?')
    .bind(actorName, grantId).run()

  // Only remove the role if no OTHER active grant still needs it
  const stillNeeded: any = await env.DB.prepare(
    `SELECT COUNT(*) as c FROM grants WHERE member_id = ? AND role_id = ? AND revoked = 0 AND disabled = 0 AND expires_at > ? AND id != ?`
  ).bind(grant.member_id, grant.role_id, Math.floor(Date.now() / 1000), grantId).first()

  if (s.guildId && grant.role_id && !(stillNeeded?.c > 0)) {
    try {
      await discordFetch(env, `/guilds/${s.guildId}/members/${grant.member_id}/roles/${grant.role_id}`, { method: 'DELETE' })
    } catch (e) {
      console.error('Role removal failed:', e)
    }
  }
  return { ok: true }
}

// Pause/resume a grant. Disabling removes the Discord role (unless another
// active grant needs it); enabling gives it back. Shared by admin panel and /grants.
export const setGrantDisabled = async (env: Env, grantId: number, disabled: boolean) => {
  const grant: any = await env.DB.prepare('SELECT * FROM grants WHERE id = ?').bind(grantId).first()
  if (!grant) return { ok: false, error: 'Grant not found' }
  if (grant.revoked) return { ok: false, error: 'Grant is revoked' }
  if (!!grant.disabled === disabled) return { ok: true, already: true }

  const s = await getDiscordSettings(env)
  const now = Math.floor(Date.now() / 1000)
  await env.DB.prepare('UPDATE grants SET disabled = ? WHERE id = ?').bind(disabled ? 1 : 0, grantId).run()

  if (!s.guildId || !grant.role_id) return { ok: true }

  try {
    if (disabled) {
      const stillNeeded: any = await env.DB.prepare(
        `SELECT COUNT(*) as c FROM grants WHERE member_id = ? AND role_id = ? AND revoked = 0 AND disabled = 0 AND expires_at > ? AND id != ?`
      ).bind(grant.member_id, grant.role_id, now, grantId).first()
      if (!(stillNeeded?.c > 0)) {
        await discordFetch(env, `/guilds/${s.guildId}/members/${grant.member_id}/roles/${grant.role_id}`, { method: 'DELETE' })
      }
    } else {
      await discordFetch(env, `/guilds/${s.guildId}/members/${grant.member_id}/roles/${grant.role_id}`, { method: 'PUT' })
    }
  } catch (e) {
    console.error('Grant role sync failed:', e)
    return { ok: false, error: `Saved but Discord role update failed: ${e instanceof Error ? e.message : e}` }
  }
  return { ok: true }
}

// Cancel a paid order: revoke only the grants THIS order created, release
// its codes, mark the order cancelled and update the Discord message.
// Access from other orders is untouched (revokeGrant keeps the role while
// any other active grant needs it).
export const cancelPaidOrder = async (env: Env, orderId: string, actor?: { id?: string; name?: string }) => {
  const order: any = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first()
  if (!order) return { ok: false, error: 'Order not found' }
  if (order.status !== 'paid') return { ok: true, already: true, status: order.status }

  const grants = await env.DB.prepare(
    'SELECT id FROM grants WHERE order_id = ? AND revoked = 0'
  ).bind(orderId).all<any>()
  for (const g of grants.results) {
    await revokeGrant(env, g.id, actor)
  }

  await env.DB.prepare(
    `UPDATE codes SET status = 'available', order_id = NULL, sold_at = NULL WHERE order_id = ?`
  ).bind(orderId).run()

  await env.DB.prepare(
    `UPDATE orders SET status = 'cancelled', updated_at = unixepoch(), cancelled_by = ?, cancelled_by_name = ? WHERE id = ?`
  ).bind(actor?.id || null, actor?.name || null, orderId).run()

  // Revoke backend subscriptions for fulfilled items — the backend is the
  // source of truth, so a cancelled order must not leave live subscriptions.
  // processBackendRevokes tracks per-item status, protects shared
  // subscriptions (manual_review), records failures, and only resyncs the
  // role once revocation is confirmed — never claims success otherwise.
  const revoke = await processBackendRevokes(env, orderId)

  await markOrderMessageCancelled(env, orderId, actor?.name)
  return { ok: true, revokeStatus: revoke.revokeStatus, revokeError: revoke.revokeError }
}

// End all active access a member has for one product (/removeaccess).
// Order matters: the BACKEND is revoked and verified FIRST (exact
// subscription ids, shared-purchase guard). D1 grant rows and the
// Discord role are only touched after the backend outcome is known —
// if backend revocation fails or is blocked by a shared paid purchase,
// nothing is hidden or half-removed: grants stay, the role stays, and
// the caller reports the real failure.
export const endProductAccess = async (env: Env, memberId: string, productId: string, actor?: { id?: string; name?: string }) => {
  const rows = await env.DB.prepare(
    `SELECT id FROM grants WHERE member_id = ? AND product_id = ? AND revoked = 0`
  ).bind(memberId, productId).all<any>()

  // Backend revocation — only when the license backend is configured.
  let backend: any = { ok: true, skipped: 'not configured' }
  if (licenseConfigured(env)) {
    const prod: any = await env.DB.prepare('SELECT name FROM products WHERE id = ?').bind(productId).first()
    try {
      backend = await revokeBackendProductAccess(env, {
        memberId,
        productId,
        productName: prod?.name || null,
        actor,
      })
    } catch (e) {
      backend = { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  // Backend failed or was blocked (shared purchase / partial failure):
  // leave D1 grants and the role untouched so state stays consistent —
  // the member's access genuinely still exists.
  if (backend.ok === false) {
    await resyncRoleForMember(env, memberId)
    return { ok: false, count: 0, backend }
  }

  for (const g of rows.results) {
    await revokeGrant(env, g.id, actor)
  }

  // Role follows REAL state: remaining D1 grants + backend eligibility.
  await resyncRoleForMember(env, memberId)

  return { ok: true, count: rows.results.length, backend }
}

// ---------- Cron: expire grants every 5 minutes ----------

export const runGrantExpiry = async (env: Env) => {
  const now = Math.floor(Date.now() / 1000)
  const expired = await env.DB.prepare(
    `SELECT * FROM grants WHERE revoked = 0 AND expires_at <= ? LIMIT 100`
  ).bind(now).all<any>()
  if (!expired.results.length) return { processed: 0 }

  const s = await getDiscordSettings(env)
  const backendOn = licenseConfigured(env)
  const customerCache = new Map<string, any>()
  const customerFor = async (memberId: string) => {
    if (!backendOn || !memberId) return null
    if (!customerCache.has(memberId)) {
      try {
        const { customer } = await getCustomer(env, memberId)
        customerCache.set(memberId, customer)
      } catch {
        customerCache.set(memberId, undefined) // backend unreachable — fall back to D1 logic
      }
    }
    return customerCache.get(memberId)
  }
  let processed = 0

  for (const grant of expired.results) {
    try {
      // Backend is the source of truth for purchased subscriptions: if the
      // customer's backend record still shows an eligible subscription, do
      // NOT revoke the grant or strip the role — refresh expiry instead.
      const customer = await customerFor(grant.member_id)
      if (customer && backendEligible(customer)) {
        const subs: any[] = customer.subscriptions || []
        const eligibleSubs = subs.filter((x: any) =>
          ['active', 'pending'].includes(String(x?.status || '').toLowerCase()) && !customer.frozen && !customer.banned)
        const latest = eligibleSubs.reduce((a: any, b: any) => {
          const ea = a?.lifetime ? LIFETIME_EXPIRY : a?.expiresAt ? Math.floor(new Date(a.expiresAt).getTime() / 1000) : 0
          const eb = b?.lifetime ? LIFETIME_EXPIRY : b?.expiresAt ? Math.floor(new Date(b.expiresAt).getTime() / 1000) : 0
          return eb > ea ? b : a
        }, null)
        const newExpiry = latest?.lifetime ? LIFETIME_EXPIRY
          : latest?.expiresAt ? Math.floor(new Date(latest.expiresAt).getTime() / 1000) : null
        if (newExpiry && newExpiry > now) {
          await env.DB.prepare('UPDATE grants SET expires_at = ? WHERE id = ?').bind(newExpiry, grant.id).run()
          processed++
          continue
        }
      }

      // Don't strip the role while another active grant uses it
      const stillNeeded: any = await env.DB.prepare(
        `SELECT COUNT(*) as c FROM grants WHERE member_id = ? AND role_id = ? AND revoked = 0 AND disabled = 0 AND expires_at > ? AND id != ?`
      ).bind(grant.member_id, grant.role_id, now, grant.id).first()

      // Also keep the role if the backend shows ANY eligible subscription
      // (covers grants mirrored from other orders/products).
      const backendKeepsRole = !!(customer && backendEligible(customer))

      if (s.guildId && grant.role_id && !(stillNeeded?.c > 0) && !backendKeepsRole) {
        await discordFetch(env, `/guilds/${s.guildId}/members/${grant.member_id}/roles/${grant.role_id}`, { method: 'DELETE' })
      }
      await env.DB.prepare('UPDATE grants SET revoked = 1 WHERE id = ?').bind(grant.id).run()
      processed++
    } catch (e) {
      // Discord failed — leave revoked=0 so the next cron run retries
      console.error(`Grant expiry failed for grant ${grant.id}:`, e)
    }
  }
  return { processed }
}

// Confirm Payment: mark the order paid (+ ticket). License fulfillment and
// role grants are a SEPARATE step (Confirm License button -> license backend).
// Kept as a named export for the existing call sites.
export const acceptOrderWithGrant = async (env: Env, orderId: string, origin?: string, opts?: { skipTicket?: boolean; actor?: { id: string; name?: string } }) => {
  return updateOrderStatus(env, orderId, 'paid', origin, opts)
}

// ---------- /grants command (admin-only list with revoke) ----------

export const GRANTS_PAGE_SIZE = 8

export const GRANTS_COMMAND = {
  type: 1,
  name: 'grants',
  description: 'List access grants (admin only)',
}

// Builds the ephemeral /grants message: content + components (revoke + paging).
export const buildGrantsView = async (env: Env, page = 0) => {
  const rows = await env.DB.prepare(
    `SELECT g.*, COALESCE(g.product_name, p.name) AS rp, COALESCE(g.plan_label, pl.label) AS rpl
     FROM grants g
     LEFT JOIN plans pl ON g.plan_id = pl.id
     LEFT JOIN products p ON g.product_id = p.id
     ORDER BY g.created_at DESC LIMIT 300`
  ).all<any>()

  const now = Math.floor(Date.now() / 1000)
  const all = rows.results.map((g: any) => ({
    ...g,
    status: g.revoked ? 'Revoked' : g.disabled ? 'Inactive' : g.expires_at > now ? 'Active' : 'Ended',
  }))
  const pages = Math.max(1, Math.ceil(all.length / GRANTS_PAGE_SIZE))
  page = Math.min(Math.max(0, page), pages - 1)
  const items = all.slice(page * GRANTS_PAGE_SIZE, (page + 1) * GRANTS_PAGE_SIZE)

  const who = (g: any) => (g.discord_user ? `${g.discord_user} (<@${g.member_id}>)` : `<@${g.member_id}>`)
  const expiryLabel = (g: any) => isLifetimeExpiry(g.expires_at) ? 'Never expires' : `<t:${g.expires_at}:R> · <t:${g.expires_at}:F>`
  const remainingLabel = (g: any) => (g.status === 'Active' && !isLifetimeExpiry(g.expires_at)) ? ` · ⏱ ${timeLeftBreakdown(g.expires_at)} left` : ''
  const lines = items.map((g: any) =>
    `• ${who(g)} — ${g.rp || g.product_id || '?'} / ${g.rpl || g.plan_id} — expires ${expiryLabel(g)}${remainingLabel(g)} — **${g.status}**${g.added_by ? ` — added by ${g.added_by}` : ''}`
  )
  const content = items.length
    ? `**Access Grants** (page ${page + 1}/${pages})\n\n${lines.join('\n')}`
    : '**Access Grants**\n\nNo grants yet.'

  const components: any[] = []
  const actionButtons = items
    .filter((g: any) => g.status === 'Active' || g.status === 'Inactive')
    .map((g: any) => g.status === 'Active'
      ? {
          type: 2, style: 4,
          label: `Revoke #${g.id}`.slice(0, 80),
          custom_id: `grant_revoke:${g.id}:${page}`,
        }
      : {
          type: 2, style: 3,
          label: `Activate #${g.id}`.slice(0, 80),
          custom_id: `grant_toggle:${g.id}:${page}`,
        })
  for (let i = 0; i < actionButtons.length; i += 5) {
    components.push({ type: 1, components: actionButtons.slice(i, i + 5) })
  }
  components.push({
    type: 1,
    components: [
      { type: 2, style: 2, label: '◀ Prev', custom_id: `grants_page:${page - 1}`, disabled: page <= 0 },
      { type: 2, style: 2, label: 'Next ▶', custom_id: `grants_page:${page + 1}`, disabled: page >= pages - 1 },
    ],
  })

  return { content, components }
}

// ---------- Slash command registration ----------

export const GIVEACCESS_COMMAND = {
  type: 1,
  name: 'giveaccess',
  description: 'Give a server member timed access to a plan (assigns its Discord role)',
  options: [
    { type: 6, name: 'member', description: 'The server member', required: true },
    { type: 3, name: 'plan', description: 'Which plan', required: true, autocomplete: true },
    { type: 10, name: 'duration', description: 'Amount (defaults to the plan duration)', required: false },
    {
      type: 3, name: 'unit', description: 'Time unit', required: false,
      choices: [
        { name: 'Hours', value: 'hours' },
        { name: 'Days', value: 'days' },
        { name: 'Weeks', value: 'weeks' },
      ],
    },
  ],
}

export const CHECKACCESS_COMMAND = {
  type: 1,
  name: 'checkaccess',
  description: 'Show a member\'s subscriptions (admin only)',
  options: [
    { type: 6, name: 'user', description: 'The server member', required: true },
  ],
}

export const REMOVEACCESS_COMMAND = {
  type: 1,
  name: 'removeaccess',
  description: 'End a member\'s subscription to a product (admin only)',
  options: [
    { type: 6, name: 'user', description: 'The server member', required: true },
    { type: 3, name: 'product', description: 'Which product', required: true, autocomplete: true },
  ],
}

export const LOOKUP_COMMAND = {
  type: 1,
  name: 'lookup',
  description: 'Look up a member\'s license status (admin only — never shows keys)',
  options: [
    { type: 6, name: 'user', description: 'The server member', required: true },
  ],
}

// /setupdate — publish a LAUNCHER release immediately (admin only), then
// post the update announcement to the configured release channel. Sends the
// typed values to the secure signed-release backend which validates, signs,
// and publishes in one step. retry_announcement resends a failed Discord
// announcement without republishing. Executor/spoofer updates are separate.
export const SETUPDATE_COMMAND = {
  type: 1,
  name: 'setupdate',
  description: 'Publish a launcher update + Discord announcement (admin only)',
  options: [
    { type: 3, name: 'version', description: 'Version number, e.g. 1.2.0', required: false },
    { type: 3, name: 'url', description: 'HTTPS download URL', required: false },
    { type: 3, name: 'sha256', description: 'SHA-256 hex of the file (Get-FileHash)', required: false },
    { type: 3, name: 'filename', description: 'Release/executable name, e.g. SpoFexSetup-1.2.0.exe', required: false },
    { type: 5, name: 'required', description: 'Force update before launcher use', required: false },
    { type: 5, name: 'retry_announcement', description: 'Resend the Discord announcement for the last published release (does NOT republish)', required: false },
  ],
}

export const ALL_COMMANDS = [GIVEACCESS_COMMAND, GRANTS_COMMAND, CHECKACCESS_COMMAND, REMOVEACCESS_COMMAND, LOOKUP_COMMAND, SETUPDATE_COMMAND]

let registered = false

// Auto-register global commands once per isolate (needs DISCORD_APPLICATION_ID)
export const ensureCommandsRegistered = async (env: Env) => {
  const appId = (env as any).DISCORD_APPLICATION_ID
  if (!appId || registered) return
  registered = true
  try {
    await discordFetch(env, `/applications/${appId}/commands`, {
      method: 'PUT',
      body: JSON.stringify(ALL_COMMANDS),
    })
    console.log('Discord slash commands registered')
  } catch (e) {
    console.error('Command registration failed:', e)
  }
}
