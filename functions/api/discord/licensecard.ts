import type { Env } from '../../../types/env'
import { getCustomer, ensureKey, revealKey, getKeyStatus, licenseConfigured } from '../license/client'

// ---------- License Center card ----------
// Builds the ephemeral "My License" view for ONE Discord user. The caller
// is always the interaction's own user.id (Discord-verified) or an admin
// explicitly looking up another user — plaintext is only ever included
// when `includeKey` is true (the owner themselves).

const subLine = (s: any): string => {
  const product = String(s?.product || 'unknown')
  const name = String(s?.typeName || 'Subscription')
  const status = String(s?.status || 'unknown')
  let when = ''
  if (s?.lifetime) when = ' · never expires'
  else if (s?.expiresAt) {
    const ts = Math.floor(new Date(s.expiresAt).getTime() / 1000)
    when = Number.isFinite(ts) ? ` · ends <t:${ts}:R>` : ''
  }
  const left = s?.remainingSeconds != null && !s?.lifetime
    ? ` (${Math.max(0, Math.ceil(Number(s.remainingSeconds) / 86400))}d left)` : ''
  const pend = s?.pending ? ' · pending' : ''
  return `• **${product} — ${name}**: ${status}${pend}${when}${left}`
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
  try {
    const ensured: any = await ensureKey(env, discordId) // existing key only — customer exists
    keyId = ensured?.keyId ? String(ensured.keyId) : null
    if (keyId) {
      const st = await getKeyStatus(env, keyId)
      const doc: any = st.json?.key || null
      if (doc) {
        hwidBound = !!doc.hwidBound
        if (doc.frozen) lines.push('🔒 **Frozen**' + (doc.frozenReason ? ` — ${doc.frozenReason}` : ''))
        if (doc.banned) lines.push('⛔ **Banned**' + (doc.banReason ? ` — ${doc.banReason}` : ''))
        keyPreview = doc.keyPreview || keyPreview
        // NOTE: doc.key may contain legacy plaintext — never display it.
      }
    }
    keyPreview = ensured?.keyPreview || keyPreview
  } catch { /* status lookup is best-effort */ }

  if (opts?.label) lines.push(`**${opts.label}**`, '')
  lines.push(`🔑 Key: \`${keyPreview || 'hidden'}\``)
  if (hwidBound) lines.push('🖥️ HWID-bound')
  lines.push('')

  const subs: any[] = Array.isArray(customer.subscriptions) ? customer.subscriptions : []
  if (!subs.length) {
    lines.push('_No subscriptions yet._')
  } else {
    lines.push('**Subscriptions**')
    for (const s of subs) lines.push(subLine(s))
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
