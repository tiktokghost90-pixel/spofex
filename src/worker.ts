import { onRequestGet as productsGet } from '../functions/api/products'
import { onRequestPost as ordersPost } from '../functions/api/orders'
import { onRequestGet as orderGet } from '../functions/api/orders/[id]'
import { onRequestPost as orderVerifyPost } from '../functions/api/orders/[id]/verify'
import { onRequestGet as settingsGet, onRequestPost as settingsPost } from '../functions/api/settings'
import { handleAdminApi } from '../functions/api/admin-data'
import { onRequestGet as couponsGet } from '../functions/api/coupons'
import { onRequestGet as orderStatusGet } from '../functions/api/order-status'
import { onRequestGet as proofGet, onRequestPost as proofPost } from '../functions/api/proof'
import { onRequestPost as discordInteractionsPost } from '../functions/api/discord/interactions'
import { onRequestGetStart as oauthStart, onRequestGetCallback as oauthCallback, onRequestGetWhoami as oauthWhoami } from '../functions/api/discord/oauth'
import { onRequestPost as discordUnlink } from '../functions/api/discord/unlink'
import { runGrantExpiry } from '../functions/api/discord/grants'
import { onRequestPost as checkMemberPost } from '../functions/api/check-member'
import { onRequestGet as releaseGet } from '../functions/api/release'
import { onRequestGet as ogImageGet, injectOgMeta } from '../functions/api/og-meta'
import { onRequestGet as avatarGet } from '../functions/api/avatar'
import { onRequestGet as programGet } from '../functions/api/program'

interface Env {
  DB: D1Database
  PROOFS: R2Bucket
  ASSETS: Fetcher
  ADMIN_TOKEN?: string
  DISCORD_BOT_TOKEN?: string
  DISCORD_PUBLIC_KEY?: string
  DISCORD_APPLICATION_ID?: string
}

const methodNotAllowed = () =>
  new Response(JSON.stringify({ error: 'Method not allowed' }), {
    status: 405,
    headers: { 'Content-Type': 'application/json' },
  })

const json404 = () =>
  new Response(JSON.stringify({ error: 'Not found' }), {
    status: 404,
    headers: { 'Content-Type': 'application/json' },
  })

// Production security headers applied to every response (API + assets).
// CSP allows only same-origin scripts/styles/connects plus Discord's
// OAuth/API endpoints — the SPA is fully self-hosted.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://discord.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self' https://discord.com",
].join('; ')

const withSecurityHeaders = (res: Response): Response => {
  const headers = new Headers(res.headers)
  headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains')
  headers.set('x-content-type-options', 'nosniff')
  headers.set('referrer-policy', 'strict-origin-when-cross-origin')
  headers.set('x-frame-options', 'DENY')
  headers.set('content-security-policy', CSP)
  headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=()')
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

const routeRequest = async (request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> => {
    const url = new URL(request.url)
    const path = url.pathname.replace(/\/+$/, '') || '/'
    const method = request.method.toUpperCase()

    // API routing — run_worker_first ensures these hit the worker
    if (path.startsWith('/api')) {
      // /api/admin and /api/admin/*
      if (path === '/api/admin' || path.startsWith('/api/admin/')) {
        const sub = path === '/api/admin' ? '' : path.slice('/api/admin/'.length)
        return handleAdminApi(request, env, sub)
      }

      // /api/release/latest — public launcher release manifest (written by /setupdate)
      if (path === '/api/release/latest' || path === '/api/release') {
        if (method === 'GET') return releaseGet({ request, env } as any)
        return methodNotAllowed()
      }

      // /api/products
      if (path === '/api/products') {
        if (method === 'GET') return productsGet({ request, env } as any)
        return methodNotAllowed()
      }

      // /api/coupons (public validation)
      if (path === '/api/coupons') {
        if (method === 'GET') return couponsGet({ request, env } as any)
        return methodNotAllowed()
      }

      // /api/order-status (public, token-protected)
      if (path === '/api/order-status') {
        if (method === 'GET') return orderStatusGet({ request, env } as any)
        return methodNotAllowed()
      }

      // /api/check-member — Discord username verification (rate-limited)
      if (path === '/api/check-member') {
        if (method === 'POST') return checkMemberPost({ request, env } as any)
        return methodNotAllowed()
      }

      // /api/discord/oauth/* — Discord OAuth2 identity verification
      if (path === '/api/discord/oauth/start') {
        if (method === 'GET') return oauthStart({ request, env } as any)
        return methodNotAllowed()
      }
      if (path === '/api/discord/oauth/callback') {
        if (method === 'GET') return oauthCallback({ request, env } as any)
        return methodNotAllowed()
      }
      if (path === '/api/discord/whoami') {
        if (method === 'GET') return oauthWhoami({ request, env } as any)
        return methodNotAllowed()
      }
      if (path === '/api/discord/unlink') {
        if (method === 'POST') return discordUnlink({ request, env } as any)
        return methodNotAllowed()
      }

      // /api/discord/interactions — Discord bot endpoint (signature-verified inside)
      if (path === '/api/discord/interactions') {
        if (method === 'POST') return discordInteractionsPost({ request, env, ctx: _ctx } as any)
        return methodNotAllowed()
      }

      // /api/proof — upload receipt (POST) and serve receipt (GET /api/proof/:key)
      if (path === '/api/proof') {
        if (method === 'POST') return proofPost({ request, env } as any)
        return methodNotAllowed()
      }
      const proofMatch = path.match(/^\/api\/proof\/(.+)$/)
      if (proofMatch) {
        if (method === 'GET') {
          return proofGet({ params: { key: decodeURIComponent(proofMatch[1]) }, request, env } as any)
        }
        return methodNotAllowed()
      }

      // /api/orders
      if (path === '/api/orders') {
        if (method === 'POST') return ordersPost({ request, env } as any)
        return methodNotAllowed()
      }

      // /api/orders/:id/verify
      const verifyMatch = path.match(/^\/api\/orders\/([^/]+)\/verify$/)
      if (verifyMatch) {
        if (method === 'POST') return orderVerifyPost({ request, env } as any)
        return methodNotAllowed()
      }

      // /api/orders/:id
      const orderMatch = path.match(/^\/api\/orders\/([^/]+)$/)
      if (orderMatch) {
        if (method === 'GET') {
          return orderGet({ params: { id: orderMatch[1] }, request, env } as any)
        }
        return methodNotAllowed()
      }

      // /api/settings
      if (path === '/api/settings') {
        if (method === 'GET') return settingsGet({ env } as any)
        if (method === 'POST') return settingsPost({ request, env } as any)
        return methodNotAllowed()
      }

      // /api/og-image — admin-uploaded Discord link-preview banner (R2)
      if (path === '/api/og-image') {
        if (method === 'GET') return ogImageGet({ env } as any)
        return methodNotAllowed()
      }

      // /api/avatar — admin-uploaded website profile picture (R2)
      if (path === '/api/avatar') {
        if (method === 'GET') return avatarGet({ env } as any)
        return methodNotAllowed()
      }

      // /api/program/:product — Executor/Spoofer binaries for launcher updates (R2)
      const programMatch = path.match(/^\/api\/program\/(executor|spoofer)(\.exe)?$/)
      if (programMatch) {
        if (method === 'GET') return programGet({ params: { product: programMatch[1] }, env } as any)
        return methodNotAllowed()
      }

      return json404()
    }

    // Static assets / SPA fallback — inject admin-configured Open Graph
    // metadata into HTML so Discord/Twitter previews stay current.
    const res = await env.ASSETS.fetch(request)
    const contentType = res.headers.get('content-type') || ''
    if (method === 'GET' && contentType.includes('text/html')) {
      const html = await res.text()
      const injected = await injectOgMeta(html, env, url.origin)
      const headers = new Headers(res.headers)
      headers.delete('content-length')
      headers.delete('etag')
      // HTML is dynamic (OG injection) — never let the CDN edge cache it.
      // cloudflare-cdn-cache-control overrides edge TTL even under cache rules.
      headers.set('cache-control', 'no-cache, must-revalidate')
      headers.set('cloudflare-cdn-cache-control', 'no-store')
      return new Response(injected, { status: res.status, headers })
    }
    return res
}

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> =>
    routeRequest(request, env, ctx).then(withSecurityHeaders),

  // Cron: expire Discord role grants every 5 minutes
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runGrantExpiry(env))
  },
} satisfies ExportedHandler<Env>
