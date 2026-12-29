import type { Env } from '../../../types/env'
import {
  licenseConfigured, getCustomer, backendEligible, signedWebhookPost,
  resolveBackendProduct, revokeSubscriptionById,
} from './client'
import { discordFetch, getDiscordSettings } from '../discord/lib'

// ---------- Backend revocation ----------
// The backend keeps ONE shared subscription per Discord user per product:
// repeat purchases of the same product+type EXTEND it. The refund webhook
// revokes by the original purchase externalId but always lands on that
// shared subscription — so we must never revoke when another valid paid
// order still depends on it. Those items go to 'manual_review'.
//
// Per-item states (order_items.backend_revoke_status):
//   'none' | 'pending' | 'succeeded' | 'failed' | 'manual_review'
// Order rollup (orders.revoke_status): same set minus 'none' handling.

const CLAIM_STALE_S = 600 // a crashed claim may be reclaimed after 10 min

// externalIds per unit — MUST match the purchase convention in fulfill.ts:
// unit 0 = stored external_id (or reconstructed base), units 1+ = `_u{n}`.
const unitExternalIds = (order: any, item: any): string[] => {
  const qty = Math.max(1, Math.floor(Number(item.quantity) || 1))
  const base = item.external_id
    || `order_${order.short_id || order.id.slice(0, 8)}_item_${item.id}`
  return Array.from({ length: qty }, (_, u) => (u === 0 ? base : `${base}_u${u}`))
}

// True when the same Discord user has ANOTHER paid, fulfilled, non-cancelled
// order containing an item that maps to the same backend product. In that
// case the backend subscription is shared and must not be revoked.
const otherValidPurchaseExists = async (env: Env, order: any, backendProduct: string): Promise<boolean> => {
  if (!order.discord_member_id) return false
  const rows = await env.DB.prepare(
    `SELECT oi.product_name, oi.product_id FROM order_items oi
     JOIN orders o ON oi.order_id = o.id
     WHERE o.discord_member_id = ? AND o.id != ? AND o.status = 'paid'
       AND oi.fulfillment_status = 'fulfilled'`
  ).bind(String(order.discord_member_id), order.id).all<any>()
  for (const r of rows.results || []) {
    const bp = await resolveBackendProduct(env, { productId: r.product_id, productName: r.product_name })
    if (bp && bp === backendProduct) return true
  }
  return false
}

// Strict target verification — the backend refund endpoint matches the
// subscription by tx.product + tx.typeName and FALLS BACK to the newest
// non-revoked sub for that product. The backend keeps at most ONE
// subscription per (Discord user, product), but we still refuse to call
// revoke unless we can prove the live backend state matches this item's
// purchase. Anything ambiguous -> manual_review, never a guessed revoke.
const verifyRevokeTarget = (item: any, customer: any, backendProduct: string): { ok: boolean; manual?: boolean; error?: string } => {
  const subs: any[] = Array.isArray(customer?.subscriptions) ? customer.subscriptions : []
  const liveForProduct = subs.filter(s => s?.product === backendProduct && s?.status !== 'revoked')

  if (item.backend_subscription_id) {
    const target = subs.find(s => String(s?.id) === String(item.backend_subscription_id))
    if (!target) {
      return { ok: false, manual: true, error: 'Stored backend subscription id not found on the customer key — cannot verify revoke target' }
    }
    if (target.product !== backendProduct) {
      return { ok: false, manual: true, error: `Backend subscription product mismatch ("${target.product}" != "${backendProduct}") — refusing to revoke` }
    }
    return { ok: true }
  }

  // No stored subscription id (e.g. key recovered via duplicate path):
  // only safe when the product has at most one live subscription — which
  // is guaranteed by the backend model, but verified here anyway.
  if (liveForProduct.length > 1) {
    return { ok: false, manual: true, error: `Ambiguous revoke target: ${liveForProduct.length} live "${backendProduct}" subscriptions and no stored subscription id` }
  }
  return { ok: true }
}

// Attempt backend revoke for every unit of one item. Returns the final
// per-item status. Caller must hold the revoke claim.
const revokeItemUnits = async (env: Env, order: any, item: any): Promise<{ status: string; error: string | null }> => {
  const externalIds = unitExternalIds(order, item)
  let firstError: string | null = null

  for (let u = 0; u < externalIds.length; u++) {
    const externalId = externalIds[u]
    let res: any
    try {
      res = await signedWebhookPost(env, '/webhooks/refund', {
        externalId,
        action: 'revoke',
        reason: 'order_cancelled',
        provider: 'spofex',
      })
    } catch (e) {
      firstError = `unit ${u + 1}: ${e instanceof Error ? e.message : String(e)}`
      break
    }
    if (res.status === 200 && res.json?.ok) continue // revoked or duplicate — idempotent
    // 404 = backend has no transaction for this externalId. For items whose
    // fulfillment never completed, that unit was likely never purchased —
    // safe to skip. For 'fulfilled' items it means an externalId mismatch.
    if (res.status === 404 && item.fulfillment_status !== 'fulfilled') continue
    firstError = `unit ${u + 1}: HTTP ${res.status} ${(res.json?.error || res.json?.message || res.raw || '').slice(0, 200)}`
    break
  }

  return firstError ? { status: 'failed', error: firstError.slice(0, 400) } : { status: 'succeeded', error: null }
}

// Process one item's revocation under an atomic claim so concurrent
// cancel/retry requests can't double-run it. `customer` is the fetched
// backend customer record (null when lookup failed — caller decides).
const processItem = async (env: Env, order: any, item: any, customer: any, customerLookupFailed: boolean): Promise<void> => {
  const claimToken = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`
  const claim = await env.DB.prepare(
    `UPDATE order_items SET backend_revoke_claim = ?, backend_revoke_claim_at = unixepoch()
     WHERE id = ? AND backend_revoke_status IN ('pending','failed','manual_review')
       AND (backend_revoke_claim IS NULL OR backend_revoke_claim_at < unixepoch() - ?)`
  ).bind(claimToken, item.id, CLAIM_STALE_S).run()
  const claimed = (claim as any)?.meta?.changes ?? 0
  if (!claimed) return // succeeded already, or another worker holds a fresh claim

  const finish = (status: string, error: string | null, attemptsDelta = 0) =>
    env.DB.prepare(
      `UPDATE order_items SET backend_revoke_status = ?, backend_revoke_error = ?,
        backend_revoke_attempts = backend_revoke_attempts + ?,
        backend_revoke_at = unixepoch(), backend_revoke_claim = NULL, backend_revoke_claim_at = NULL
       WHERE id = ?`
    ).bind(status, error, attemptsDelta, item.id).run()

  try {
    const backendProduct = await resolveBackendProduct(env, {
      productId: item.product_id,
      productName: item.product_name,
    })
    if (!backendProduct) {
      await finish('manual_review', `Cannot resolve "${item.product_name}" to a license product — assign Launcher License in Admin → Products`)
      return
    }
    if (customerLookupFailed) {
      await finish('failed', 'Backend customer lookup failed — cannot verify revoke target, retry later')
      return
    }
    const target = verifyRevokeTarget(item, customer, backendProduct)
    if (!target.ok) {
      await finish('manual_review', target.error || 'Revoke target could not be verified')
      return
    }
    if (await otherValidPurchaseExists(env, order, backendProduct)) {
      await finish('manual_review',
        `Backend keeps one shared "${backendProduct}" subscription per customer — another paid order still uses it, so this purchase cannot be revoked individually. Resolve manually (refund/extend decision).`)
      return
    }
    const r = await revokeItemUnits(env, order, item)
    await finish(r.status, r.error, 1)
  } catch (e) {
    await finish('failed', `Revocation error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 400), 1)
  }
}

// Recompute the order-level rollup from per-item states.
const recomputeOrderStatus = async (env: Env, orderId: string) => {
  const rows = await env.DB.prepare(
    `SELECT backend_revoke_status AS s, backend_revoke_error AS e FROM order_items
     WHERE order_id = ? AND backend_revoke_status != 'none'`
  ).bind(orderId).all<any>()
  const items = rows.results || []
  if (!items.length) {
    await env.DB.prepare(`UPDATE orders SET revoke_status = 'none', revoke_error = NULL WHERE id = ?`).bind(orderId).run()
    return 'none'
  }
  const has = (s: string) => items.some(i => i.s === s)
  const status = has('failed') ? 'failed'
    : has('manual_review') ? 'manual_review'
    : has('pending') ? 'pending'
    : 'succeeded'
  const errors = [...new Set(items.map(i => i.e).filter(Boolean))].join(' | ')
  await env.DB.prepare(`UPDATE orders SET revoke_status = ?, revoke_error = ? WHERE id = ?`)
    .bind(status, errors ? errors.slice(0, 500) : null, orderId).run()
  return status
}

// Reconcile the shared Discord role against ACTUAL backend state plus
// remaining D1 grants. Never trusts stale grant rows alone.
export const resyncRoleForMember = async (env: Env, discordId: string) => {
  if (!licenseConfigured(env) || !discordId) return
  try {
    const { customer } = await getCustomer(env, discordId)
    const s = await getDiscordSettings(env)
    const backendKeeps = backendEligible(customer)
    const stillNeeded: any = await env.DB.prepare(
      `SELECT COUNT(*) as c FROM grants WHERE member_id = ? AND role_id = ? AND revoked = 0 AND disabled = 0 AND expires_at > ?`
    ).bind(discordId, s.subscriptionRoleId, Math.floor(Date.now() / 1000)).first()
    if (s.guildId && s.subscriptionRoleId) {
      const path = `/guilds/${s.guildId}/members/${discordId}/roles/${s.subscriptionRoleId}`
      if (backendKeeps || (stillNeeded?.c > 0)) {
        await discordFetch(env, path, { method: 'PUT' })
      } else {
        await discordFetch(env, path, { method: 'DELETE' }).catch(() => {})
      }
    }
  } catch (e) {
    console.error('Role resync failed:', e)
  }
}

const resyncRole = async (env: Env, order: any) => {
  await resyncRoleForMember(env, String(order.discord_member_id || ''))
}

// Entries point: mark candidate items pending, evaluate + revoke each,
// roll up order status, then reconcile the role — but ONLY when no
// revocation is still pending/failed (backend truth is then reliable).
// 'manual_review' still resyncs: another valid purchase legitimately keeps
// the customer eligible.
export const processBackendRevokes = async (env: Env, orderId: string) => {
  const order: any = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first()
  if (!order) return { ok: false, error: 'Order not found' }

  if (licenseConfigured(env)) {
    // Items that reached (or may have reached) the backend get tracked.
    // 'fulfilled' = confirmed purchases; 'failed'/'processing' may hold
    // partially-applied units, so they are revoked too (idempotent).
    await env.DB.prepare(
      `UPDATE order_items SET backend_revoke_status = 'pending'
       WHERE order_id = ? AND fulfillment_status IN ('fulfilled','failed','processing')
         AND backend_revoke_status = 'none'`
    ).bind(orderId).run()
  } else {
    // Backend unreachable/unconfigured — never silently drop revocation.
    await env.DB.prepare(
      `UPDATE order_items SET backend_revoke_status = 'failed',
        backend_revoke_error = 'License backend not configured — manual revocation required'
       WHERE order_id = ? AND fulfillment_status IN ('fulfilled','failed','processing')
         AND backend_revoke_status = 'none'`
    ).bind(orderId).run()
  }

  const items = await env.DB.prepare(
    `SELECT * FROM order_items WHERE order_id = ? AND backend_revoke_status IN ('pending','failed','manual_review')`
  ).bind(orderId).all<any>()

  // Fetch the backend customer record ONCE — needed to verify revoke
  // targets. A lookup failure marks items 'failed' (retryable), never
  // proceeds with an unverified revoke.
  let customer: any = null
  let customerLookupFailed = false
  const backendOn = licenseConfigured(env)
  if (backendOn && order.discord_member_id && (items.results || []).length) {
    try {
      const res = await getCustomer(env, String(order.discord_member_id))
      customer = res.customer
    } catch (e) {
      customerLookupFailed = true
      console.error(`Revoke: customer lookup failed for order ${orderId}:`, e)
    }
  } else if (backendOn && (items.results || []).length) {
    customerLookupFailed = true // fulfilled items imply a discord_member_id; missing = bad state
  }

  if (backendOn) {
    for (const item of items.results || []) {
      await processItem(env, order, item, customer, customerLookupFailed)
    }
  }

  const revokeStatus = await recomputeOrderStatus(env, orderId)
  const revokeError = (await env.DB.prepare('SELECT revoke_error FROM orders WHERE id = ?').bind(orderId).first<any>())?.revoke_error || null

  if (revokeStatus === 'failed' || revokeStatus === 'pending') {
    // Backend still shows the subscription as active — do NOT touch the
    // role: a PUT would restore access we failed to revoke, a DELETE would
    // strip access the backend still considers valid. Wait for retry.
    console.warn(`Order ${orderId} cancelled but backend revoke status=${revokeStatus} — role left unchanged pending retry`)
  } else {
    await resyncRole(env, order)
  }

  return { ok: true, revokeStatus, revokeError }
}

// Admin "Retry Revoke" — reprocess failed/pending items and re-evaluate
// manual_review items (another order may have been cancelled since).
// Idempotent: per-item claims + backend-side externalId dedupe.
export const retryBackendRevoke = async (env: Env, orderId: string) => {
  const order: any = await env.DB.prepare('SELECT id, status, revoke_status FROM orders WHERE id = ?').bind(orderId).first()
  if (!order) return { ok: false, error: 'Order not found' }
  if (order.status !== 'cancelled' && order.status !== 'refunded') {
    return { ok: false, error: `Order is ${order.status} — revocation only applies to cancelled/refunded orders` }
  }
  return processBackendRevokes(env, orderId)
}

// Order ids of the grants this /removeaccess call is ending. Purchases
// represented by those grants are "covered" by the removal — every OTHER
// paid+fulfilled order for the same backend product is NOT, and its
// subscription dependency must block revocation (shared sub protection).
const coveredOrderIds = async (env: Env, memberId: string, productId: string): Promise<Set<string>> => {
  const rows = await env.DB.prepare(
    `SELECT DISTINCT order_id FROM grants WHERE member_id = ? AND product_id = ? AND order_id IS NOT NULL`
  ).bind(memberId, productId).all<any>()
  return new Set((rows.results || []).map((r: any) => String(r.order_id)))
}

// True when the member has a paid, fulfilled order — NOT covered by the
// grants being removed — that resolves to the same backend product. The
// backend keeps ONE shared subscription per (user, product), so revoking
// it would silently break that other purchase's access.
const uncoveredPaidPurchaseExists = async (
  env: Env, memberId: string, backendProduct: string, covered: Set<string>
): Promise<boolean> => {
  const rows = await env.DB.prepare(
    `SELECT oi.order_id, oi.product_id, oi.product_name FROM order_items oi
     JOIN orders o ON oi.order_id = o.id
     WHERE o.discord_member_id = ? AND o.status = 'paid'
       AND oi.fulfillment_status = 'fulfilled'`
  ).bind(memberId).all<any>()
  for (const r of rows.results || []) {
    if (covered.has(String(r.order_id))) continue
    const bp = await resolveBackendProduct(env, { productId: r.product_id, productName: r.product_name })
    if (bp && bp === backendProduct) return true
  }
  return false
}

const SHARED_SUB_ERROR = (backendProduct: string) =>
  `Backend keeps one shared "${backendProduct}" subscription per customer — another paid order still uses it. Revoke via order cancellation or resolve manually.`

// List a member's removable backend subscriptions for one store product.
// "Removable" = effective status active | pending | expired (never
// revoked). Pending subs are included — they never needed activation.
export const listProductBackendSubs = async (
  env: Env, memberId: string, productId: string, productName?: string | null
): Promise<{ ok: boolean; configured: boolean; backendProduct: string | null; subs: any[]; error?: string }> => {
  if (!licenseConfigured(env)) return { ok: true, configured: false, backendProduct: null, subs: [] }
  const backendProduct = await resolveBackendProduct(env, { productId, productName })
  if (!backendProduct) return { ok: true, configured: true, backendProduct: null, subs: [] }
  try {
    const { customer } = await getCustomer(env, memberId)
    const subs = (Array.isArray(customer?.subscriptions) ? customer.subscriptions : [])
      .filter((s: any) => s?.product === backendProduct && s?.status !== 'revoked')
    return { ok: true, configured: true, backendProduct, subs }
  } catch (e) {
    return { ok: false, configured: true, backendProduct, subs: [], error: e instanceof Error ? e.message : String(e) }
  }
}

// Exact-ID revoke + post-call verification, shared by the picker path
// (revokeSelectedBackendSub) and the whole-product path
// (revokeBackendProductAccess). ok=true ONLY when the backend confirms
// THIS sub id ended up revoked — never claimed otherwise.
const revokeSubVerified = async (
  env: Env, memberId: string, sub: any
): Promise<{ ok: boolean; error?: string; wrongTarget?: boolean }> => {
  let res: any
  try {
    res = await revokeSubscriptionById(env, memberId, String(sub.id))
  } catch (e) {
    return { ok: false, error: `Backend revoke call failed: ${e instanceof Error ? e.message : e}` }
  }
  if (res.status === 404) {
    return { ok: false, error: 'Backend reports this subscription no longer exists (stale selection) — run /removeaccess again.' }
  }
  if (!(res.ok && res.json?.ok)) {
    return { ok: false, error: `Backend rejected revocation: HTTP ${res.status} ${(res.json?.error || res.raw || '').slice(0, 200)}` }
  }

  // Verify against live backend state — the EXACT sub id must now be
  // revoked. Never report success without this check.
  const { customer: after } = await getCustomer(env, memberId)
  const afterSub = (Array.isArray(after?.subscriptions) ? after.subscriptions : [])
    .find((s: any) => String(s?.id) === String(sub.id))
  if (afterSub?.status !== 'revoked') {
    return {
      ok: false,
      wrongTarget: true,
      error: `Backend accepted the revoke but "${sub.typeName || 'the selected subscription'}" still shows as ${afterSub?.status || 'missing'} — manual review required.`,
    }
  }
  return { ok: true }
}

// Retire a member's D1 grant rows for one store product. Called ONLY
// after backend revocation is verified — grants mirror backend truth.
const revokeProductGrants = async (
  env: Env, memberId: string, productId: string, actor?: { id?: string; name?: string }
): Promise<number> => {
  const actorName = actor?.name || actor?.id || null
  const grantRows = await env.DB.prepare(
    'SELECT id FROM grants WHERE member_id = ? AND product_id = ? AND revoked = 0'
  ).bind(memberId, productId).all<any>()
  let n = 0
  for (const g of grantRows.results || []) {
    await env.DB.prepare('UPDATE grants SET revoked = 1, removed_by = ?, removed_at = unixepoch() WHERE id = ?')
      .bind(actorName, g.id).run()
      .then(() => { n++ })
      .catch(() => {})
  }
  return n
}

// Revoke ONE specific backend subscription (by serialized sub.id) for a
// member+store product via the exact-ID bot endpoint
// (POST /bot/customers/:discordId/subscriptions/:subId/revoke).
// This is ACCESS revocation only — no PurchaseTransaction is touched,
// so no financial refund can occur. Works for active, pending (never
// activated — no HWID needed) and expired subs; already-revoked is an
// idempotent no-op. After the call we re-fetch and verify the EXACT
// sub id ended up revoked — success is never claimed otherwise.
export const revokeSelectedBackendSub = async (
  env: Env,
  opts: { memberId: string; productId: string; productName?: string | null; subId: string; actor?: { id?: string; name?: string } }
): Promise<any> => {
  if (!licenseConfigured(env)) return { ok: false, error: 'License backend is not configured' }
  const backendProduct = await resolveBackendProduct(env, { productId: opts.productId, productName: opts.productName })
  if (!backendProduct) return { ok: true, skipped: 'no license mapping' }

  const { customer } = await getCustomer(env, opts.memberId)
  const allSubs: any[] = Array.isArray(customer?.subscriptions) ? customer.subscriptions : []
  const sub = allSubs.find((s: any) => String(s?.id) === String(opts.subId))
  if (!sub) return { ok: false, error: 'Selected subscription no longer exists on the customer key (stale selection)' }
  if (sub.product !== backendProduct) {
    return { ok: false, error: `Selected subscription belongs to "${sub.product}", not "${backendProduct}"` }
  }
  if (sub.status === 'revoked') return { ok: false, error: 'Selected subscription is already revoked' }

  // Shared-subscription guard: when this is the LAST live sub for the
  // product, revoking it ends all backend access for the product — refuse
  // if a paid order NOT covered by this member's product grants still
  // depends on the shared subscription.
  const liveForProduct = allSubs.filter((s: any) =>
    s?.product === backendProduct && s?.status !== 'revoked')
  if (liveForProduct.length === 1) {
    const covered = await coveredOrderIds(env, opts.memberId, opts.productId)
    if (await uncoveredPaidPurchaseExists(env, opts.memberId, backendProduct, covered)) {
      return { ok: false, shared: true, error: SHARED_SUB_ERROR(backendProduct) }
    }
  }

  const r = await revokeSubVerified(env, opts.memberId, sub)
  if (!r.ok) return { ok: false, wrongTarget: r.wrongTarget, error: r.error }

  // Re-fetch to count remaining live subs for this product.
  const { customer: after } = await getCustomer(env, opts.memberId)
  const afterSubs: any[] = Array.isArray(after?.subscriptions) ? after.subscriptions : []
  const liveRemaining = afterSubs.filter((s: any) =>
    s?.product === backendProduct && ['active', 'pending'].includes(String(s?.status || ''))
  ).length

  // Selected sub confirmed revoked. D1 grants represent product-level
  // access: only retire them when NO live subscription remains for this
  // backend product — otherwise unrelated access must stay untouched.
  let grantsRevoked = 0
  if (liveRemaining === 0) {
    // The role itself is reconciled authoritatively by resyncRoleForMember
    // below (backend + remaining grants), so no per-grant Discord call.
    grantsRevoked = await revokeProductGrants(env, opts.memberId, opts.productId, opts.actor)
  }
  await resyncRoleForMember(env, opts.memberId)

  return {
    ok: true,
    revoked: true,
    typeName: sub.typeName || null,
    product: backendProduct,
    subId: String(sub.id),
    grantsRevoked,
    remainingLive: liveRemaining,
  }
}

// ---------- /removeaccess: revoke a member's backend access for ONE
// store product. Every live backend subscription for the resolved
// product is revoked by its EXACT subdocument id via
// POST /bot/customers/:discordId/subscriptions/:subId/revoke — never the
// purchase-level refund webhook, which picks a target by typeName and
// can hit the wrong subscription. Access revocation only: no
// PurchaseTransaction is touched, so no financial refund can occur.
//
// Shared-subscription protection: the backend keeps ONE shared
// subscription per (Discord user, product). Purchases covered by this
// member's product grants are being removed together; if ANOTHER paid,
// fulfilled, uncovered order still depends on the shared subscription we
// refuse and report it — never silently break paid access.
export const revokeBackendProductAccess = async (
  env: Env,
  opts: { memberId: string; productId: string; productName?: string | null; actor?: { id?: string; name?: string } }
): Promise<any> => {
  if (!licenseConfigured(env)) return { ok: true, skipped: 'backend not configured' }
  const backendProduct = await resolveBackendProduct(env, {
    productId: opts.productId,
    productName: opts.productName,
  })
  if (!backendProduct) return { ok: true, skipped: 'no license mapping' }

  const { customer } = await getCustomer(env, opts.memberId)
  const liveSubs: any[] = (Array.isArray(customer?.subscriptions) ? customer.subscriptions : [])
    .filter((s: any) => s?.product === backendProduct && s?.status !== 'revoked')
  if (!liveSubs.length) return { ok: true, revoked: 0, note: 'no live backend subscription', product: backendProduct }

  // Shared-subscription guard — see coveredOrderIds/uncoveredPaidPurchaseExists.
  const covered = await coveredOrderIds(env, opts.memberId, opts.productId)
  if (await uncoveredPaidPurchaseExists(env, opts.memberId, backendProduct, covered)) {
    return { ok: false, shared: true, error: SHARED_SUB_ERROR(backendProduct) }
  }

  // Revoke EVERY live sub for this product by exact id, verifying each
  // against live backend state. Partial failures are reported, never
  // hidden — the caller keeps D1 state untouched unless all went through.
  const revokedSubs: any[] = []
  const failures: string[] = []
  for (const sub of liveSubs) {
    const r = await revokeSubVerified(env, opts.memberId, sub)
    if (r.ok) revokedSubs.push({ id: String(sub.id), typeName: sub.typeName || null })
    else failures.push(`${sub.typeName || 'subscription'}: ${r.error}`)
  }

  if (failures.length) {
    return {
      ok: false,
      product: backendProduct,
      revoked: revokedSubs.length,
      failed: failures.length,
      revokedSubs,
      error: failures[0],
      errors: failures.slice(0, 5),
    }
  }
  return { ok: true, revoked: revokedSubs.length, revokedSubs, product: backendProduct }
}
