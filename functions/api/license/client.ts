import type { Env } from '../../types/env'

// License Backend client — implements WEBSITE_INTEGRATION_CONTRACT exactly.
// All secrets stay server-side; nothing here is reachable from the browser.

const API = '/api/v1'

export const licenseConfig = (env: Env) => {
  const e = env as any
  return {
    apiBase: String(e.API_BASE || '').trim().replace(/\/+$/, ''),
    webhookSecret: String(e.WEBHOOK_SECRET || '').trim(),
    botApiKey: String(e.BOT_API_KEY || '').trim(),
  }
}

export const licenseConfigured = (env: Env) => {
  const c = licenseConfig(env)
  return !!(c.apiBase && c.webhookSecret && c.botApiKey)
}

// ---------- Website product -> backend product mapping ----------
// Backend accepts only "executor" | "spoofer". Admin-overridable via the
// settings key `license_product_map` (JSON object). Anything absent is
// UNMAPPED — callers must block, never guess.
const DEFAULT_PRODUCT_MAP: Record<string, 'executor' | 'spoofer'> = {
  'robrun cheat external': 'executor',
  'spoofer (temp)': 'spoofer',
  'spoofer (perm)': 'spoofer',
}

const normName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')

const getProductMap = async (env: Env): Promise<Record<string, string>> => {
  const map: Record<string, string> = { ...DEFAULT_PRODUCT_MAP }
  try {
    const row: any = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'license_product_map'`).first()
    if (row?.value) Object.assign(map, JSON.parse(row.value))
  } catch { /* bad JSON — defaults still apply */ }
  return map
}

// Resolve a website product name to the backend product enum, or null.
export const backendProductForName = async (env: Env, productName: string): Promise<string | null> => {
  const map = await getProductMap(env)
  const name = String(productName || '')
  const hit = map[name.toLowerCase()] || map[normName(name)]
  return hit && VALID_BACKEND_PRODUCTS.includes(hit as any) ? hit : null
}

// The only license products the backend/launcher support.
export const VALID_BACKEND_PRODUCTS = ['executor', 'spoofer'] as const

// Distinct license products present in the live backend catalog
// (GET /bot/types). Returns [{id, types}] — real identifiers only.
export const backendProductCatalog = async (env: Env): Promise<{ id: string; types: number }[]> => {
  const types = await getSubscriptionTypes(env)
  const counts = new Map<string, number>()
  for (const t of types) {
    const p = String(t?.product || '')
    if (p) counts.set(p, (counts.get(p) || 0) + 1)
  }
  return [...counts.entries()].map(([id, types]) => ({ id, types }))
}

// True when `value` is a backend license product we can sell against:
// must be a known enum AND (when the catalog is reachable) present in it.
export const isSupportedLicenseProduct = async (env: Env, value: string): Promise<boolean> => {
  const v = String(value || '').toLowerCase()
  if (!VALID_BACKEND_PRODUCTS.includes(v as any)) return false
  try {
    const catalog = await backendProductCatalog(env)
    if (catalog.length && !catalog.some(c => c.id === v)) return false
  } catch { /* catalog unreachable — enum check above still applies */ }
  return true
}

// Single resolution path shared by purchases, /giveaccess and revocation:
// the product's saved license_product assignment wins; the legacy
// license_product_map name lookup is only a fallback for products that
// have not been assigned yet.
export const resolveBackendProduct = async (
  env: Env,
  opts: { productId?: string | number | null; productName?: string | null }
): Promise<string | null> => {
  if (opts.productId != null && opts.productId !== '') {
    try {
      const row: any = await env.DB.prepare('SELECT license_product FROM products WHERE id = ?')
        .bind(String(opts.productId)).first()
      const v = String(row?.license_product || '').toLowerCase()
      if (VALID_BACKEND_PRODUCTS.includes(v as any)) return v
    } catch { /* column may not exist on very old DBs — fall through */ }
  }
  return backendProductForName(env, String(opts.productName || ''))
}

// ---------- HMAC-signed webhook POST (purchase / refund) ----------
// Signs "${timestampMs}.${rawBody}" — the exact bytes sent are the bytes signed.
export const signedWebhookPost = async (env: Env, path: string, payload: any) => {
  const { apiBase, webhookSecret } = licenseConfig(env)
  if (!apiBase || !webhookSecret) throw new Error('License backend not configured (API_BASE/WEBHOOK_SECRET)')

  const body = JSON.stringify(payload)
  const ts = String(Date.now())

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(webhookSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${body}`))
  const signature = [...new Uint8Array(sigBuf)].map(b => b.toString(16).padStart(2, '0')).join('')

  const res = await fetch(`${apiBase}${API}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Timestamp': ts,
      'X-Signature': signature,
    },
    body,
    signal: AbortSignal.timeout(20000),
  })
  const text = await res.text().catch(() => '')
  let json: any = null
  try { json = JSON.parse(text) } catch { /* non-JSON error body */ }
  return { status: res.status, ok: res.ok, json, raw: text.slice(0, 500) }
}

// ---------- Bot API (X-Api-Key) ----------
export const botFetch = async (env: Env, path: string, init?: RequestInit) => {
  const { apiBase, botApiKey } = licenseConfig(env)
  if (!apiBase || !botApiKey) throw new Error('License backend not configured (API_BASE/BOT_API_KEY)')
  const res = await fetch(`${apiBase}${API}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-Api-Key': botApiKey,
      ...(init?.headers || {}),
    },
    signal: AbortSignal.timeout(20000),
  })
  const text = await res.text().catch(() => '')
  let json: any = null
  try { json = JSON.parse(text) } catch { /* ignore */ }
  return { status: res.status, ok: res.ok, json, raw: text.slice(0, 500) }
}

// ---------- Subscription type catalog (cached ~60s per isolate) ----------
let typesCache: { at: number; types: any[] } | null = null

export const getSubscriptionTypes = async (env: Env): Promise<any[]> => {
  if (typesCache && Date.now() - typesCache.at < 60_000) return typesCache.types
  const res = await botFetch(env, '/bot/types')
  if (!res.ok) throw new Error(`GET /bot/types failed: HTTP ${res.status}`)
  const types = Array.isArray(res.json?.types) ? res.json.types : []
  typesCache = { at: Date.now(), types }
  return types
}

// eligible = not frozen/banned AND >=1 subscription with effective status
// active or pending. Backend is the source of truth.
export const backendEligible = (customer: any): boolean => {
  if (!customer) return false
  if (customer.frozen || customer.banned) return false
  const subs = Array.isArray(customer.subscriptions) ? customer.subscriptions : []
  return subs.some((s: any) => ['active', 'pending'].includes(String(s?.status || '').toLowerCase()))
}

export const getCustomer = async (env: Env, discordId: string) => {
  const res = await botFetch(env, `/bot/customers/${encodeURIComponent(discordId)}`)
  if (res.status === 404) return { ok: true, status: 404, customer: null }
  if (!res.ok) throw new Error(`GET /bot/customers failed: HTTP ${res.status}`)
  return { ok: true, status: 200, customer: res.json }
}

export const ensureKey = async (env: Env, discordId: string) => {
  const res = await botFetch(env, `/bot/customers/${encodeURIComponent(discordId)}/ensure-key`, { method: 'POST', body: '{}' })
  if (!res.ok) throw new Error(`ensure-key failed: HTTP ${res.status} ${res.raw}`)
  return res.json as any
}

export const revealKey = async (env: Env, keyOrId: string) => {
  const res = await botFetch(env, `/bot/keys/${encodeURIComponent(keyOrId)}/reveal`, { method: 'POST', body: '{}' })
  return { status: res.status, ok: res.ok, json: res.json, raw: res.raw }
}

// Revoke ONE exact subscription by its backend subdocument id
// (POST /bot/customers/:discordId/subscriptions/:subId/revoke).
// Access revocation only — never a financial refund. Idempotent:
// already-revoked returns { ok:true, alreadyRevoked:true }.
export const revokeSubscriptionById = async (env: Env, discordId: string, subId: string) => {
  const res = await botFetch(
    env,
    `/bot/customers/${encodeURIComponent(discordId)}/subscriptions/${encodeURIComponent(subId)}/revoke`,
    { method: 'POST', body: JSON.stringify({ reason: 'admin_removeaccess' }) }
  )
  return { status: res.status, ok: res.ok, json: res.json, raw: res.raw }
}

// Full serialized key info (hwidBound, frozen, subscriptions, ...).
// json.key is the serializeKey document — never contains plaintext
// unless the backend stored a legacy plaintext `key` field.
export const getKeyStatus = async (env: Env, keyOrId: string) => {
  const res = await botFetch(env, `/bot/keys/${encodeURIComponent(keyOrId)}/status`)
  return { status: res.status, ok: res.ok, json: res.json, raw: res.raw }
}

// ---------- License key encryption at rest (AES-GCM, server-side only) ----------
const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf as ArrayBuffer)))
const unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0))

const kek = async (env: Env) => {
  const secret = String((env as any).LICENSE_KEY_KEK || '').trim()
  if (!secret) throw new Error('LICENSE_KEY_KEK not configured')
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

export const encryptKey = async (env: Env, plaintext: string): Promise<string> => {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await kek(env), new TextEncoder().encode(plaintext))
  return `v1.${b64(iv)}.${b64(ct)}`
}

export const decryptKey = async (env: Env, stored: string): Promise<string | null> => {
  try {
    const [, ivB64, ctB64] = stored.split('.')
    if (!ivB64 || !ctB64) return null
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(ivB64) }, await kek(env), unb64(ctB64))
    return new TextDecoder().decode(pt)
  } catch {
    return null
  }
}
