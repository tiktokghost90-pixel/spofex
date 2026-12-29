import type { Env } from '../types/env'
import { readSession } from './discord/oauth'
import { decryptKey } from './license/client'

// Public order status lookup by unguessable order token.
// The token alone shows order STATUS only — license keys are returned
// exclusively when the request carries a valid OAuth session whose Discord
// ID matches the order's verified Discord identity.
export async function onRequestGet({ request, env }: { request: Request; env: Env }) {
  const token = new URL(request.url).searchParams.get('token')
  if (!token) return Response.json({ error: 'token required' }, { status: 400 })

  const order = await env.DB.prepare(
    `SELECT o.id, o.short_id, o.status, o.created_at, o.license_status, o.discord, o.discord_member_id, o.discord_verified_at,
            p.name as product_name, pl.label as plan_label
     FROM orders o
     JOIN products p ON o.product_id = p.id
     JOIN plans pl ON o.plan_id = pl.id
     WHERE o.order_token = ?`
  ).bind(token).first<any>()

  if (!order) return Response.json({ error: 'not_found' }, { status: 404 })

  // Verified-identity check: OAuth session cookie must match the order's
  // OAuth-verified Discord ID. A URL token alone never reveals keys.
  const session = await readSession(env, request.headers.get('cookie'))
  const authorized = !!(
    session &&
    order.status === 'paid' &&
    order.discord_verified_at &&
    order.discord_member_id &&
    session.id === String(order.discord_member_id)
  )

  // Multi-item orders: list every item; legacy orders fall back to product/plan
  let items: any[] | null = null
  try {
    const rows = await env.DB.prepare(
      `SELECT oi.id, oi.quantity, oi.fulfillment_status, oi.delivery_status, oi.delivery_error,
              oi.license_key, oi.fulfillment_error, oi.backend_subscription_id,
              p.name as product, pl.label as plan
       FROM order_items oi
       JOIN products p ON oi.product_id = p.id
       JOIN plans pl ON oi.plan_id = pl.id
       WHERE oi.order_id = ? ORDER BY oi.id`
    ).bind(order.id).all<any>()
    if (rows.results.length) items = rows.results
  } catch { /* order_items may not exist yet */ }

  // Decrypt and expose license keys ONLY for the verified owner
  let licenses: any[] | null = null
  if (authorized && items?.length) {
    licenses = []
    for (const i of items) {
      let key: string | null = null
      if (i.fulfillment_status === 'fulfilled' && i.license_key) {
        key = await decryptKey(env, i.license_key)
      }
      licenses.push({
        product: i.product,
        plan: i.plan,
        quantity: i.quantity,
        fulfillment_status: i.fulfillment_status || 'pending',
        delivery_status: i.delivery_status || null,
        fulfillment_error: i.fulfillment_error || null,
        key, // null until fulfilled; plaintext only for the verified owner
      })
    }
  }

  // Discord link state for the customer-facing unlink/relink flow.
  // can_unlink: the OAuth session matches the bound Discord AND no license
  // has been fulfilled yet — after fulfillment the link locks so issued
  // licenses can never transfer to a different Discord account.
  const discordLinked = !!(order.discord_member_id && order.discord_verified_at)
  const hasFulfilled = !!items?.some((i: any) => i.fulfillment_status === 'fulfilled')
    || ['fulfilled', 'partial'].includes(String(order.license_status || ''))
  const sessionOwnsLink = !!(session && discordLinked && session.id === String(order.discord_member_id))
  const canUnlink = sessionOwnsLink && !hasFulfilled

  return Response.json({
    id: order.id,
    order_number: order.short_id || order.id,
    status: order.status,
    license_status: order.license_status || 'none',
    product: order.product_name,
    plan: order.plan_label,
    items: items?.map(i => ({ product: i.product, plan: i.plan, quantity: i.quantity })),
    licenses, // null unless the verified Discord session matches
    discord_verified: authorized,
    discord_linked: discordLinked,
    discord_linked_name: sessionOwnsLink ? (order.discord || null) : null,
    can_unlink: canUnlink,
    discord_link_locked: discordLinked && hasFulfilled,
    created_at: order.created_at,
  })
}
