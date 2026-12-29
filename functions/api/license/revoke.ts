import type { Env } from '../../../types/env'
import {
  licenseConfigured, getCustomer, backendEligible, signedWebhookPost,
  resolveBackendProduct,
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

// Shared-subscription guard: another paid+fulfilled order item for the
// same member that resolves to the same backend product keeps the sub alive.
const paidOrderUsesBackendProduct = async (env: Env, memberId: string, backendProduct: string): Promise<boolean> => {
  const otherRows = await env.DB.prepare(
    `SELECT oi.product_id, oi.product_name FROM order_items oi
     JOIN orders o ON oi.order_id = o.id
     WHERE o.discord_member_id = ? AND o.status = 'paid'
       AND oi.fulfillment_status = 'fulfilled'`
  ).bind(memberId).all<any>()
  for (const r of otherRows.results || []) {
    const bp = await resolveBackendProduct(env, { productId: r.product_id, productName: r.product_name })
    if (bp === backendProduct) return true
  }
  return false
}

// Collect purchase externalIds for a member+store product, with a
// typeName hint (plan label) used to predict which backend subscription
// a refund webhook would revoke. Sources: grants.license_external_id
// (giveaccess) + order_items.external_id/_u{n} via grants.order_id —
// same convention as unitExternalIds in this file.
const collectProductPurchaseRefs = async (
  env: Env, memberId: string, productId: string, productName?: string | null
): Promise<{ externalId: string; hint: string | null }[]> => {
  const refs = new Map<string, string | null>()
  const grants = await env.DB.prepare(
    'SELECT id, order_id, license_external_id, plan_label FROM grants WHERE member_id = ? AND product_id = ?'
  ).bind(memberId, productId).all<any>()

  for (const g of grants.results || []) {
    if (g.license_external_id) refs.set(String(g.license_external_id), g.plan_label || null)
    if (g.order_id) {
      // Only items of THIS product — an order may contain other products
      // whose purchase references must not be revoked here.
      const ord: any = await env.DB.prepare('SELECT short_id FROM orders WHERE id = ?').bind(g.order_id).first()
      const items = await env.DB.prepare(
        `SELECT id, quantity, external_id, plan_label FROM order_items
         WHERE order_id = ? AND (product_id = ? OR product_name = ?)`
      ).bind(g.order_id, productId, productName || '').all<any>()
      const baseTag = ord?.short_id || String(g.order_id).slice(0, 8)
      for (const it of items.results || []) {
        const qty = Math.max(1, Math.floor(Number(it.quantity) || 1))
        const base = it.external_id || `order_${baseTag}_item_${it.id}`
        for (let u = 0; u < qty; u++) {
          refs.set(u === 0 ? base : `${base}_u${u}`, it.plan_label || null)
        }
      }
    }
  }
  return [...refs.entries()].map(([externalId, hint]) => ({ externalId, hint }))
}

const normTxt = (s: any) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '')

// Mirror of the backend refund target pick (webhooks.js /refund): among
// non-revoked subs for the tx's product, best = typeName match first,
// then effective-active before pending/expired. Used to predict — and
// verify — exactly which subscription a refund will revoke.
const predictRefundTarget = (subs: any[], product: string, typeName: string): any => {
  // Backend compares typeName with strict === — mirror that exactly.
  const score = (s: any) =>
    (String(s?.typeName || '') === String(typeName || '') ? 0 : 2) +
    (String(s?.status || '') === 'active' ? 0 : 1)
  return (subs || [])
    .filter((s: any) => s?.product === product && s?.status !== 'revoked')
    .sort((a: any, b: any) => score(a) - score(b))[0] || null
}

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

// Revoke ONE specific backend subscription (by serialized sub.id) for a
// member+store product. The backend only revokes via /webhooks/refund by
// purchase externalId and picks the best-matching sub itself — so we
// predict the target per purchase reference, only call when the predicted
// target IS the selected sub, then re-fetch and verify the selected sub
// actually ended up revoked. Anything ambiguous -> clear error, never a
// guessed revoke.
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

  // Shared-subscription guard — identical to whole-product revocation.
  if (await paidOrderUsesBackendProduct(env, opts.memberId, backendProduct)) {
    return {
      ok: false, shared: true,
      error: `Backend keeps one shared "${backendProduct}" subscription — a paid order still uses it. Revoke via order cancellation or resolve manually.`,
    }
  }

  const refs = await collectProductPurchaseRefs(env, opts.memberId, opts.productId, opts.productName)
  if (!refs.length) {
    return {
      ok: false,
      error: `Backend subscription "${sub.typeName || backendProduct}" exists but no purchase reference was found for this access — manual backend revocation required.`,
    }
  }

  // Rank purchase references by how well their plan/type hint matches the
  // selected sub's typeName — the tx typeName is what the backend matches on.
  const hintScore = (hint: string | null) => {
    const h = normTxt(hint)
    const t = normTxt(sub.typeName)
    if (!h || !t) return 1
    if (h === t || h.includes(t) || t.includes(h)) return 0
    return 1
  }
  const ordered = [...refs].sort((a, b) => hintScore(a.hint) - hintScore(b.hint))

  // Pick the first reference whose predicted refund target IS the selected
  // sub. typeName guess = hint (plan label ≈ custom typeName / catalog name).
  let chosen: { externalId: string; typeName: string } | null = null
  for (const r of ordered) {
    const guess = r.hint || String(sub.typeName || '')
    const predicted = predictRefundTarget(allSubs, backendProduct, guess)
    if (predicted && String(predicted.id) === String(sub.id)) {
      chosen = { externalId: r.externalId, typeName: guess }
      break
    }
  }
  if (!chosen) {
    return {
      ok: false,
      error: `Cannot safely isolate "${sub.typeName || 'this'}" — multiple "${backendProduct}" subscriptions exist and no purchase reference provably targets it. Resolve manually in the backend.`,
    }
  }

  let res: any
  try {
    res = await signedWebhookPost(env, '/webhooks/refund', {
      externalId: chosen.externalId,
      action: 'revoke',
      reason: 'admin_removeaccess',
      provider: 'spofex',
    })
  } catch (e) {
    return { ok: false, error: `Backend revoke call failed: ${e instanceof Error ? e.message : e}` }
  }
  if (!(res.status === 200 && res.json?.ok)) {
    return { ok: false, error: `Backend rejected revocation: HTTP ${res.status} ${(res.json?.error || res.raw || '').slice(0, 200)}` }
  }

  // Verify against live backend state — never trust the call alone.
  const { customer: after } = await getCustomer(env, opts.memberId)
  const afterSubs: any[] = Array.isArray(after?.subscriptions) ? after.subscriptions : []
  const afterSub = afterSubs.find((s: any) => String(s?.id) === String(sub.id))
  if (afterSub?.status !== 'revoked') {
    return {
      ok: false,
      wrongTarget: true,
      error: `Backend processed the refund but "${sub.typeName || 'the selected subscription'}" is still active — a different subscription may have been revoked. Manual review required.`,
    }
  }

  // Selected sub confirmed revoked. D1 grants represent product-level
  // access: only retire them when NO live subscription remains for this
  // backend product — otherwise unrelated access must stay untouched.
  const liveRemaining = afterSubs.filter((s: any) =>
    s?.product === backendProduct && ['active', 'pending'].includes(String(s?.status || ''))
  ).length

  let grantsRevoked = 0
  if (liveRemaining === 0) {
    // Retire the product's D1 grant records — the role itself is reconciled
    // authoritatively by resyncRoleForMember below (backend + remaining
    // grants), so no per-grant Discord call is needed here.
    const actorName = opts.actor?.name || opts.actor?.id || null
    const grantRows = await env.DB.prepare(
      'SELECT id FROM grants WHERE member_id = ? AND product_id = ? AND revoked = 0'
    ).bind(opts.memberId, opts.productId).all<any>()
    for (const g of grantRows.results || []) {
      await env.DB.prepare('UPDATE grants SET revoked = 1, removed_by = ?, removed_at = unixepoch() WHERE id = ?')
        .bind(actorName, g.id).run()
        .then(() => { grantsRevoked++ })
        .catch(() => {})
    }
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
// store product. The backend keeps ONE shared subscription per
// (Discord user, backend product) — identical to the order-revoke
// model — so the same shared-purchase guard applies: if another paid,
// fulfilled order still depends on that product's subscription we refuse
// and report it, never silently breaking paid access.
//
// Purchase references are collected from the member's grants for this
// product: grants.license_external_id (giveaccess) plus
// order_items.external_id/_u{n} via grants.order_id. Refund calls are
// idempotent on the backend.
export const revokeBackendProductAccess = async (
  env: Env,
  opts: { memberId: string; productId: string; productName?: string | null }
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
  if (!liveSubs.length) return { ok: true, revoked: 0, note: 'no live backend subscription' }

  // Shared-subscription guard: another paid+fulfilled order item for the
  // same member that resolves to the same backend product keeps the sub alive.
  if (await paidOrderUsesBackendProduct(env, opts.memberId, backendProduct)) {
    return {
      ok: false,
      shared: true,
      error: `Backend keeps one shared "${backendProduct}" subscription — a paid order still uses it. Revoke via order cancellation or resolve manually.`,
    }
  }

  const refs = await collectProductPurchaseRefs(env, opts.memberId, opts.productId, opts.productName)
  const externalIds = [...new Set(refs.map(r => r.externalId))]

  if (!externalIds.length) {
    return {
      ok: false,
      error: `Backend has a live "${backendProduct}" subscription but no purchase reference was found for this access — manual backend revocation required.`,
    }
  }

  const errors: string[] = []
  let revoked = 0
  for (const externalId of externalIds) {
    let res: any
    try {
      res = await signedWebhookPost(env, '/webhooks/refund', {
        externalId,
        action: 'revoke',
        reason: 'admin_removeaccess',
        provider: 'spofex',
      })
    } catch (e) {
      errors.push(`${externalId}: ${e instanceof Error ? e.message : e}`)
      continue
    }
    // 200 = revoked/duplicate (idempotent); 404 = no such purchase tx —
    // the sub may have come from a different reference, keep going.
    if (res.status === 200 && res.json?.ok) { revoked++; continue }
    if (res.status === 404) continue
    errors.push(`${externalId}: HTTP ${res.status} ${(res.json?.error || res.json?.message || res.raw || '').slice(0, 160)}`)
  }

  if (errors.length) {
    return { ok: false, revoked, errors: errors.slice(0, 5), error: errors[0] }
  }
  return { ok: true, revoked, product: backendProduct }
}
