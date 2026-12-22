import type { Env } from '../../types/env'
import { checkRateLimit, getClientIP } from '../utils/rate-limit'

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

    // If order is paid, check if code has been assigned
    let code = null
    if (order.status === 'paid') {
      const codeResult = await env.DB.prepare(
        'SELECT code FROM codes WHERE order_id = ?'
      ).bind(orderId).first()
      code = codeResult?.code
    }

    return new Response(JSON.stringify({
      id: order.id,
      product: order.product_name,
      plan: order.plan_label,
      amount: order.amount_cents / 100,
      status: order.status,
      payment_status: order.payment_status,
      code: code,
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
