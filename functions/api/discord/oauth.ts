import type { Env } from '../../../types/env'

// Discord OAuth2 Authorization Code flow — identify scope only.
// The verified Discord user ID comes exclusively from Discord's /users/@me
// after a server-side code exchange. Browser-supplied IDs/usernames are
// never trusted.

const DISCORD_API = 'https://discord.com/api/v10'
const STATE_TTL = 600 // 10 minutes
const SESSION_TTL = 60 * 60 * 24 * 7 // 7 days

const b64url = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const unb64url = (s: string) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(b, c => c.charCodeAt(0))
}
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')

const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))

const sessionSecret = (env: Env) =>
  String((env as any).OAUTH_STATE_SECRET || (env as any).DISCORD_CLIENT_SECRET || '').trim()

const hmac = async (env: Env, data: string) => {
  const secret = sessionSecret(env)
  if (!secret) throw new Error('OAUTH_STATE_SECRET not configured')
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)))
}

// Signed session cookie: spofex_did = b64url(json).hmac
export const createSessionToken = async (env: Env, discordId: string, username: string) => {
  const payload = b64url(new TextEncoder().encode(JSON.stringify({
    id: discordId, uname: username, exp: Math.floor(Date.now() / 1000) + SESSION_TTL,
  })))
  return `${payload}.${await hmac(env, payload)}`
}

export const readSession = async (env: Env, cookieHeader: string | null): Promise<{ id: string; uname: string } | null> => {
  try {
    if (!cookieHeader || !sessionSecret(env)) return null
    const cookie = cookieHeader.split(';').map(c => c.trim()).find(c => c.startsWith('spofex_did='))
    if (!cookie) return null
    const token = cookie.slice('spofex_did='.length)
    const [payload, sig] = token.split('.')
    if (!payload || !sig) return null
    const expected = await hmac(env, payload)
    if (sig !== expected) return null
    const data = JSON.parse(new TextDecoder().decode(unb64url(payload)))
    if (!data?.id || !/^\d{5,25}$/.test(String(data.id))) return null
    if (data.exp && data.exp < Math.floor(Date.now() / 1000)) return null
    return { id: String(data.id), uname: String(data.uname || '') }
  } catch {
    return null
  }
}

const sessionCookie = (token: string, maxAge: number) =>
  `spofex_did=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`

const redirect = (url: string, cookie?: string) =>
  new Response(null, {
    status: 302,
    headers: {
      location: url,
      ...(cookie ? { 'set-cookie': cookie } : {}),
    },
  })

const oauthConfig = (env: Env) => {
  const e = env as any
  return {
    clientId: String(e.DISCORD_CLIENT_ID || '').trim(),
    clientSecret: String(e.DISCORD_CLIENT_SECRET || '').trim(),
  }
}

// GET /api/discord/oauth/start?order_token=...&return=...
export const onRequestGetStart = async ({ request, env }: { request: Request; env: Env }) => {
  const url = new URL(request.url)
  const { clientId } = oauthConfig(env)
  if (!clientId || !sessionSecret(env)) {
    return Response.json({ error: 'Discord OAuth is not configured' }, { status: 503 })
  }

  const orderToken = url.searchParams.get('order_token') || ''
  const state = b64url(crypto.getRandomValues(new Uint8Array(32)))
  const stateHash = await sha256(state)

  // Resolve order_token -> order id when provided (bind identity to order)
  let orderId: string | null = null
  if (orderToken) {
    const order: any = await env.DB.prepare('SELECT id FROM orders WHERE order_token = ?').bind(orderToken).first()
    orderId = order?.id || null
  }

  await env.DB.prepare(
    'INSERT INTO oauth_states (state_hash, order_id, order_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
  ).bind(stateHash, orderId, orderToken || null, Math.floor(Date.now() / 1000) + STATE_TTL, Math.floor(Date.now() / 1000)).run()

  const redirectUri = `${url.origin}/api/discord/oauth/callback`
  const authorize = new URL('https://discord.com/oauth2/authorize')
  authorize.searchParams.set('client_id', clientId)
  authorize.searchParams.set('redirect_uri', redirectUri)
  authorize.searchParams.set('response_type', 'code')
  authorize.searchParams.set('scope', 'identify')
  authorize.searchParams.set('state', state)
  authorize.searchParams.set('prompt', 'consent')

  return redirect(authorize.toString())
}

// GET /api/discord/oauth/callback?code=...&state=...
export const onRequestGetCallback = async ({ request, env }: { request: Request; env: Env }) => {
  const url = new URL(request.url)
  const code = url.searchParams.get('code') || ''
  const state = url.searchParams.get('state') || ''
  const { clientId, clientSecret } = oauthConfig(env)

  const fail = (msg: string) => redirect(`${url.origin}/#/?oauth_error=${encodeURIComponent(msg)}`)

  if (!clientId || !clientSecret || !sessionSecret(env)) return fail('oauth_not_configured')
  if (!code || !state) return fail('missing_params')

  // Single-use, unexpired state
  const stateHash = await sha256(state)
  const row: any = await env.DB.prepare('SELECT * FROM oauth_states WHERE state_hash = ?').bind(stateHash).first()
  const now = Math.floor(Date.now() / 1000)
  if (!row || row.used_at || row.expires_at < now) return fail('invalid_state')
  await env.DB.prepare('UPDATE oauth_states SET used_at = ? WHERE state_hash = ?').bind(now, stateHash).run()

  const redirectUri = `${url.origin}/api/discord/oauth/callback`

  // Server-side code exchange
  const tokenRes = await fetch(`${DISCORD_API}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    }),
  })
  if (!tokenRes.ok) {
    console.error('OAuth token exchange failed:', tokenRes.status, await tokenRes.text().catch(() => ''))
    return fail('token_exchange_failed')
  }
  const tokens: any = await tokenRes.json()
  const accessToken = tokens?.access_token
  if (!accessToken) return fail('token_exchange_failed')

  // Verified identity — the ONLY trusted source
  const meRes = await fetch(`${DISCORD_API}/users/@me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!meRes.ok) return fail('identity_fetch_failed')
  const me: any = await meRes.json()
  const discordId = String(me?.id || '')
  if (!/^\d{5,25}$/.test(discordId)) return fail('identity_fetch_failed')
  const username = String(me?.global_name || me?.username || discordId)

  // Session cookie — proof of verified identity for order-page gating
  const session = await createSessionToken(env, discordId, username)
  const cookie = sessionCookie(session, SESSION_TTL)

  // Bind to the pending order — never overwrite an existing verification
  const orderToken = row.order_token || url.searchParams.get('order_token') || ''
  if (orderToken) {
    await env.DB.prepare(
      `UPDATE orders SET discord_member_id = ?, discord = ?, discord_verified_at = ?
       WHERE order_token = ? AND discord_verified_at IS NULL`
    ).bind(discordId, username, now, orderToken).run()
    return redirect(`${url.origin}/#order/${orderToken}`, cookie)
  }
  if (row.order_id) {
    await env.DB.prepare(
      `UPDATE orders SET discord_member_id = ?, discord = ?, discord_verified_at = ?
       WHERE id = ? AND discord_verified_at IS NULL`
    ).bind(discordId, username, now, row.order_id).run()
    const order: any = await env.DB.prepare('SELECT order_token FROM orders WHERE id = ?').bind(row.order_id).first()
    if (order?.order_token) return redirect(`${url.origin}/#order/${order.order_token}`, cookie)
  }

  return redirect(`${url.origin}/#/`, cookie)
}

// GET /api/discord/whoami — returns the verified session identity (or null)
export const onRequestGetWhoami = async ({ request, env }: { request: Request; env: Env }) => {
  const session = await readSession(env, request.headers.get('cookie'))
  return Response.json({ verified: !!session, id: session?.id || null, username: session?.uname || null })
}
