import type { Env } from '../../../types/env'
import { getCustomer, ensureKey, revealKey, getKeyStatus, licenseConfigured } from '../license/client'

// ---------- License Center card ----------
// Builds the ephemeral "My License" view for ONE Discord user. The caller
// is always the interaction's own user.id (Discord-verified) or an admin
// explicitly looking up another user — plaintext is only ever included
// when `includeKey` is true (the owner themselves).

// Backend subscription statuses (GET /bot/customers/:id → subscriptions[].status)
// are exactly: 'active' | 'pending' | 'expired' | 'revoked'. The separate
// `pending` boolean means "awaiting activation" (first HWID/login not yet
// seen). Key-level state comes from GET /bot/keys/:id/status: `frozen`
// (+frozenReason — admin freeze OR auto-freeze, e.g. concurrent device)
// and `banned` (+banReason — permanent).
const SUB_STATUS: Record<string, string> = {
  active: '🟢 Active',
  pending: '🟡 Pending',
  expired: '⚪ Expired',
  revoked: '⚫ Revoked',
}

// Human-readable remaining-time breakdown computed from the backend's
// actual expiresAt (unix seconds) minus NOW — a snapshot at render time.
// Discord's <t:..:R> alongside it keeps ticking client-side, so the pair
// is both precise and live. Seconds only appear under one hour.
export const timeLeftBreakdown = (expiresAtSec: number, nowMs: number = Date.now()): string => {
  const ms = expiresAtSec * 1000 - nowMs
  if (ms <= 0) return 'Expired'
  const s = Math.floor(ms / 1000)
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (!d && !h && !m) return sec ? `${sec} second${sec === 1 ? '' : 's'}` : 'less than a minute'
  const parts: string[] = []
  if (d) parts.push(`${d} day${d === 1 ? '' : 's'}`)
  if (h) parts.push(`${h} hour${h === 1 ? '' : 's'}`)
  parts.push(`${m} minute${m === 1 ? '' : 's'}`)
  if (!d && !h && sec) parts.push(`${sec} second${sec === 1 ? '' : 's'}`)
  return parts.join(', ')
}

// expiresAt (ISO string or ms) -> unix seconds, or null when unusable.
export const expiryUnix = (v: any): number | null => {
  if (v == null || v === '') return null
  const ms = v instanceof Date ? v.getTime() : new Date(v).getTime()
  if (!Number.isFinite(ms)) return null
  return Math.floor(ms / 1000)
}

const subLine = (s: any): string => {
  const product = String(s?.product || 'unknown')
  const name = String(s?.typeName || 'Subscription')
  const raw = String(s?.status || 'unknown')
  const status = SUB_STATUS[raw] || `❔ ${raw}`
  const awaiting = s?.pending && raw === 'active' ? ' (awaiting activation)' : ''
  const head = `• **${product} — ${name}**: ${status}${awaiting}`

  if (s?.lifetime) return `${head}\n  ♾️ Never expires`

  const ts = expiryUnix(s?.expiresAt)
  if (ts == null) {
    // Pending subs have no expiresAt until first activation — say so
    // instead of inventing a countdown.
    return s?.pending || raw === 'pending'
      ? `${head}\n  ⏱ Pending — time starts on first activation`
      : `${head}\n  ⚠️ Expiry unavailable`
  }
  return `${head}\n  ⏱ ${timeLeftBreakdown(ts)} left · ends <t:${ts}:F> (<t:${ts}:R>)`
}

// Returns { ok, content } — content is safe to show ephemerally.
export const buildLicenseCard = async (env: Env, discordId: string, opts?: { includeKey?: boolean; label?: string }): Promise<{ ok: boolean; content: string }> => {
  if (!licenseConfigured(env)) {
    return { ok: false, content: '⚠️ License backend is not configured yet.' }
  }

  let customer: any = null
  try {
    const res = await getCustomer(env, discordId)
    customer = res.customer
  } catch (e) {
    return { ok: false, content: `⚠️ License backend error: ${e instanceof Error ? e.message : 'unreachable'}` }
  }
  if (!customer) {
    return { ok: true, content: `ℹ️ No license found for <@${discordId}> — purchases appear here after fulfillment.` }
  }

  const lines: string[] = ['**SPOFEX — License Center**', '']

  // Key state: frozen / banned / HWID-bound come from the key document.
  let keyId: string | null = null
  let keyPreview: string | null = customer.keyPreview || null
  let hwidBound = false
  let keyFrozen = false
  let keyBanned = false
  try {
    const ensured: any = await ensureKey(env, discordId) // existing key only — customer exists
    keyId = ensured?.keyId ? String(ensured.keyId) : null
    if (keyId) {
      const st = await getKeyStatus(env, keyId)
      const doc: any = st.json?.key || null
      if (doc) {
        hwidBound = !!doc.hwidBound
        keyFrozen = !!doc.frozen
        keyBanned = !!doc.banned
        if (doc.frozen) lines.push('🔒 **Frozen**' + (doc.frozenReason ? ` — ${doc.frozenReason}` : ''))
        if (doc.banned) lines.push('⛔ **Banned**' + (doc.banReason ? ` — ${doc.banReason}` : ''))
        keyPreview = doc.keyPreview || keyPreview
        // NOTE: doc.key may contain legacy plaintext — never display it.
      }
    }
    keyPreview = ensured?.keyPreview || keyPreview
  } catch { /* status lookup is best-effort */ }

  if (opts?.label) lines.push(`**${opts.label}**`, '')
  lines.push(`👤 Discord ID: \`${discordId}\``)
  lines.push(`🔑 Key: \`${keyPreview || 'hidden'}\``)
  if (hwidBound) lines.push('🖥️ HWID-bound')
  // Explicit key-level state — only claim "Active" when the backend key
  // document confirms it is neither frozen nor banned.
  if (keyBanned) lines.push('**Status: ⛔ Banned**')
  else if (keyFrozen) lines.push('**Status: 🔒 Frozen**')
  else lines.push('**Status: ✅ Active**')
  lines.push('')

  const subs: any[] = Array.isArray(customer.subscriptions) ? customer.subscriptions : []
  if (!subs.length) {
    lines.push('_No subscriptions yet._')
  } else {
    lines.push('**Subscriptions**')
    for (const s of subs) lines.push(subLine(s))
    // Distinguish "has key but nothing usable" from an actually active sub.
    const hasLive = subs.some((s: any) => s?.status === 'active' && !s?.pending)
    if (!hasLive) lines.push('', '_No Active Subscription._')
  }

  // Plaintext key — ONLY for the owner viewing their own card.
  if (opts?.includeKey) {
    lines.push('')
    if (keyId) {
      const rev = await revealKey(env, keyId)
      if (rev.ok && rev.json?.key) {
        lines.push(`🔓 Your key: \`${rev.json.key}\``)
      } else {
        lines.push('_Key recovery unavailable for this license (legacy key without escrow) — use the preview above or contact support._')
      }
    } else {
      lines.push('_Key recovery unavailable — contact support._')
    }
  }

  lines.push('', '_Visible only to you._')
  return { ok: true, content: lines.join('\n').slice(0, 1900) }
}
