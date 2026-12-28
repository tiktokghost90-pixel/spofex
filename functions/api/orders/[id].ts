import type { Env } from '../../types/env'
import { checkRateLimit, getClientIP } from '../utils/rate-limit'
import { readSession } from '../discord/oauth'
import { decryptKey } from '../license/client'

export async function onRequestGet({ params, request, env }: { params: any; request: Request; env: Env }) {
  try {
    const ip = getClientIP(request)

    // Rate limiting: 10 requests per minute per IP
    if (!checkRateLimit(ip, 10, 60000)) {
      return new Response(JSON.stringify({ error: 'Too many requests' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    const orderId = params.id
    const url = new URL(request.url)
    const token = url.searchParams.get('token')

    if (!orderId || !token) {
      return new Response(JSON.stringify({ error: 'Order ID and token required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Get order with token verification
    const order = await env.DB.prepare(
      `SELECT o.*, p.name as product_name, pl.label as plan_label
       FROM orders o
       JOIN products p ON o.product_id = p.id
       JOIN plans pl ON o.plan_id = pl.id
       WHERE o.id = ? AND o.order_token = ?`
    ).bind(orderId, token).first<any>()

    if (!order) {
      return new Response(JSON.stringify({ error: 'Order not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // License keys require a verified Discord session matching the order —
    // the URL token alone is never sufficient.
    const session = await readSession(env, request.headers.get('cookie'))
    const authorized = !!(
      session &&
      order.status === 'paid' &&
      order.discord_verified_at &&
      order.discord_member_id &&
      session.id === String(order.discord_member_id)
    )

    let licenses: any[] | null = null
    if (authorized) {
      const rows = await env.DB.prepare(
        `SELECT oi.product_name, oi.plan_label, oi.quantity, oi.fulfillment_status,
                oi.delivery_status, oi.license_key, oi.fulfillment_error
         FROM order_items oi WHERE oi.order_id = ? ORDER BY oi.id`
      ).bind(orderId).all<any>().catch(() => ({ results: [] as any[] }))
      licenses = await Promise.all((rows.results || []).map(async (i: any) => ({
        product: i.product_name,
        plan: i.plan_label,
        quantity: i.quantity,
        fulfillment_status: i.fulfillment_status || 'pending',
        delivery_status: i.delivery_status || null,
        fulfillment_error: i.fulfillment_error || null,
        key: i.fulfillment_status === 'fulfilled' && i.license_key
          ? await decryptKey(env, i.license_key)
          : null,
      })))
    }

    return new Response(JSON.stringify({
      id: order.id,
      product: order.product_name,
      plan: order.plan_label,
      amount: order.amount_cents / 100,
      status: order.status,
      license_status: order.license_status || 'none',
      payment_status: order.payment_status,
      licenses,
      discord_verified: authorized,
      code: null, // legacy field — real keys come via `licenses` only
      created_at: order.created_at
    }), {
      headers: { 'Content-Type': 'application/json' }
    })

  } catch (error) {
    console.error('Error fetching order:', error)
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    })
  }
}
