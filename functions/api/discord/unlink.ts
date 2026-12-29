import type { Env } from '../../../types/env'
import { readSession } from './oauth'
import { postAudit } from './lib'

// POST /api/discord/unlink { order_token }
// Lets the verified owner detach the Discord account bound to an order so
// they can re-verify with a different account via OAuth.
//
// Safety rules:
//  - Requires the OAuth session cookie matching the order's bound Discord ID
//    (only the linked account itself can unlink — never a URL token alone).
//  - Refuses once ANY license item is fulfilled: issued licenses belong to
//    the original Discord identity on the backend, so the link locks and a
//    new Discord can NEVER inherit them (no license transfer).
//  - Single-use CAS update — concurrent unlinks can't double-apply.
export const onRequestPost = async ({ request, env }: { request: Request; env: Env }) => {
  let body: any = {}
  try { body = await request.json() } catch { /* empty */ }
  const orderToken = String(body?.order_token || '').trim()
  if (!orderToken) return Response.json({ error: 'order_token required' }, { status: 400 })

  const session = await readSession(env, request.headers.get('cookie'))
  if (!session) return Response.json({ error: 'Discord verification required' }, { status: 401 })

  const order: any = await env.DB.prepare(
    'SELECT id, short_id, status, discord, discord_member_id, discord_verified_at, license_status FROM orders WHERE order_token = ?'
  ).bind(orderToken).first()
  if (!order) return Response.json({ error: 'not_found' }, { status: 404 })

  if (!order.discord_member_id || !order.discord_verified_at) {
    return Response.json({ error: 'no_linked_discord' }, { status: 409 })
  }
  if (session.id !== String(order.discord_member_id)) {
    return Response.json({ error: 'This Discord account is not linked to this order' }, { status: 403 })
  }

  // Licenses already issued -> identity is locked. They live on the backend
  // under the ORIGINAL discordId; unlinking here must not orphan or move them.
  const fulfilled: any = await env.DB.prepare(
    `SELECT COUNT(*) AS c FROM order_items WHERE order_id = ? AND fulfillment_status = 'fulfilled'`
  ).bind(order.id).first().catch(() => null)
  const licenseDone = (fulfilled?.c || 0) > 0
    || ['fulfilled', 'partial'].includes(String(order.license_status || ''))
  if (licenseDone) {
    return Response.json(
      { error: 'Licenses were already issued to the linked Discord account — the link cannot be changed. Contact support.' },
      { status: 409 }
    )
  }

  const res = await env.DB.prepare(
    `UPDATE orders SET discord_member_id = NULL, discord = NULL, discord_verified_at = NULL, updated_at = unixepoch()
     WHERE id = ? AND discord_member_id = ? AND discord_verified_at IS NOT NULL`
  ).bind(order.id, session.id).run()
  const changed = (res as any)?.meta?.changes ?? 0
  if (!changed) {
    return Response.json({ error: 'Link changed concurrently — refresh and try again' }, { status: 409 })
  }

  await postAudit(env, {
    action: 'Discord account unlinked (customer)',
    actor: session.uname || session.id, actorId: session.id, result: 'ok',
    fields: { Order: order.short_id || order.id, PreviousDiscord: order.discord || order.discord_member_id },
  }).catch(() => {})

  return Response.json({ ok: true })
}
