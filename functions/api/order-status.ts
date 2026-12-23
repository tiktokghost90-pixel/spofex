import type { Env } from '../types/env'

// Public order status lookup by unguessable order token.
// Never returns codes unless the order is paid.
export async function onRequestGet({ request, env }: { request: Request; env: Env }) {
  const token = new URL(request.url).searchParams.get('token')
  if (!token) return Response.json({ error: 'token required' }, { status: 400 })

  const order = await env.DB.prepare(
    `SELECT o.id, o.short_id, o.status, o.created_at, p.name as product_name, pl.label as plan_label
     FROM orders o
     JOIN products p ON o.product_id = p.id
     JOIN plans pl ON o.plan_id = pl.id
     WHERE o.order_token = ?`
  ).bind(token).first<any>()

  if (!order) return Response.json({ error: 'not_found' }, { status: 404 })

  let code = null
  if (order.status === 'paid') {
    const c = await env.DB.prepare('SELECT code FROM codes WHERE order_id = ?').bind(order.id).first<any>()
    code = c?.code ?? null
  }

  // Multi-item orders: list every item; legacy orders fall back to product/plan
  let items: any[] | null = null
  try {
    const rows = await env.DB.prepare(
      `SELECT oi.quantity, p.name as product, pl.label as plan
       FROM order_items oi
       JOIN products p ON oi.product_id = p.id
       JOIN plans pl ON oi.plan_id = pl.id
       WHERE oi.order_id = ? ORDER BY oi.id`
    ).bind(order.id).all<any>()
    if (rows.results.length) items = rows.results
  } catch { /* order_items may not exist yet */ }

  return Response.json({
    id: order.id,
    order_number: order.short_id || order.id,
    status: order.status,
    product: order.product_name,
    plan: order.plan_label,
    items,
    code,
    created_at: order.created_at,
  })
}
