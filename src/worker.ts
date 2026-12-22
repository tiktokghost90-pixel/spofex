import { onRequestGet as productsGet } from '../functions/api/products'
import { onRequestPost as ordersPost } from '../functions/api/orders'
import { onRequestGet as orderGet } from '../functions/api/orders/[id]'
import { onRequestPost as orderVerifyPost } from '../functions/api/orders/[id]/verify'
import { onRequestGet as settingsGet, onRequestPost as settingsPost } from '../functions/api/settings'
import { onRequestPost as orderLegacyPost, onRequestGet as orderLegacyGet } from '../functions/api/order'
import { onRequestPost as adminPost } from '../functions/api/admin'

interface Env {
  DB: D1Database
  PROOFS: R2Bucket
  ASSETS: Fetcher
}

const methodNotAllowed = () =>
  new Response(JSON.stringify({ error: 'Method not allowed' }), {
    status: 405,
    headers: { 'Content-Type': 'application/json' },
  })

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname.replace(/\/+$/, '') || '/'
    const method = request.method.toUpperCase()

    // API routing — run_worker_first ensures these hit the worker
    if (path.startsWith('/api')) {
      // /api/products
      if (path === '/api/products') {
        if (method === 'GET') return productsGet({ request, env } as any)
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

      // /api/order (legacy)
      if (path === '/api/order') {
        if (method === 'POST') return orderLegacyPost({ request, env } as any)
        if (method === 'GET') return orderLegacyGet({ request, env } as any)
        return methodNotAllowed()
      }

      // /api/admin
      if (path === '/api/admin') {
        if (method === 'POST') return adminPost({ request, env } as any)
        return methodNotAllowed()
      }

      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // Static assets / SPA fallback
    return env.ASSETS.fetch(request)
  },
} satisfies ExportedHandler<Env>
