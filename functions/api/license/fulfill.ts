import type { Env } from '../../../types/env'
import {
  licenseConfigured, getSubscriptionTypes, signedWebhookPost,
  getCustomer, ensureKey, revealKey, encryptKey, decryptKey, backendEligible,
  resolveBackendProduct,
} from './client'
import { discordFetch, getDiscordSettings, getOrderItems } from '../discord/lib'
import { resolvePlanDuration, LIFETIME_EXPIRY } from '../discord/grants'

// ---------- Product mapping ----------
// Store product -> backend license product resolution lives in client.ts
// (resolveBackendProduct): the product's saved license_product assignment
// wins, legacy license_product_map name lookup is the fallback. Shared by
// fulfillment, /giveaccess and revocation.

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')

// ---------- Type matching ----------
// Match a website plan to an active backend subscription type by product +
// normalized name. Ambiguous or missing -> null (caller blocks the item).
const matchType = (types: any[], backendProduct: string, planLabel: string) => {
  const label = norm(planLabel)
  const candidates = types.filter(t =>
    t && t.active !== false &&
    String(t.product || '').toLowerCase() === backendProduct &&
    norm(String(t.name || '')) === label
  )
  if (candidates.length === 1) return candidates[0]
  if (candidates.length > 1) return null // ambiguous — never guess
  // Fuzzy: backend name contains the plan label or vice versa, still unique
  const fuzzy = types.filter(t =>
    t && t.active !== false &&
    String(t.product || '').toLowerCase() === backendProduct &&
    (norm(String(t.name || '')).includes(label) || label.includes(norm(String(t.name || '')))) &&
    norm(String(t.name || '')).length > 0
  )
  const uniq = [...new Map(fuzzy.map(t => [t._id, t])).values()]
  return uniq.length === 1 ? uniq[0] : null
}

// Build the purchase payload fragment for one item: {typeId} or {custom}.
// Returns {ok:true, spec} or {ok:false, error}.
const buildSubscriptionSpec = async (env: Env, item: any): Promise<any> => {
  const productName = String(item.product_name || '')
  const planLabel = String(item.plan_label || '')

  // "One time use" plans are excluded from license fulfillment entirely —
  // never mapped, never sent to the backend.
  if (/one.?time|single.?use|\bonce\b/i.test(planLabel)) {
    return { ok: false, permanent: true, error: `Plan "${planLabel}" is excluded from license fulfillment` }
  }

  const backendProduct = await resolveBackendProduct(env, {
    productId: item.product_id,
    productName,
  })

  if (!backendProduct) {
    return { ok: false, permanent: true, error: `No license assignment for "${productName}" — set Launcher License in Admin → Products` }
  }

  let types: any[] = []
  try {
    types = await getSubscriptionTypes(env)
  } catch (e) {
    return { ok: false, error: `Backend type catalog unavailable: ${e instanceof Error ? e.message : e}` }
  }

  const type = matchType(types, backendProduct, planLabel)
  if (type?._id) {
    return { ok: true, product: backendProduct, spec: { typeId: String(type._id) }, via: `type:${type.name}` }
  }

  // No catalog match — fall back to the verified custom subscription object
  // built from the website plan's own duration data.
  const plan: any = await env.DB.prepare('SELECT * FROM plans WHERE id = ?').bind(item.plan_id).first()
  const dur: any = plan ? resolvePlanDuration({ ...plan, label: planLabel }) : { kind: 'invalid' }

  if (dur.kind === 'lifetime' || /lifetime|permanent|perm\b|forever/i.test(planLabel)) {
    return { ok: true, spec: { custom: { typeName: planLabel.slice(0, 80) || 'Lifetime', lifetime: true } }, via: 'custom:lifetime', product: backendProduct }
  }
  const durationMs =
    dur.kind === 'months' ? dur.months * 30 * 86400 * 1000 :
    dur.kind === 'seconds' ? dur.seconds * 1000 : 0
  if (durationMs > 0 && Number.isFinite(durationMs)) {
    return { ok: true, spec: { custom: { typeName: planLabel.slice(0, 80) || 'Subscription', durationMs } }, via: 'custom:duration', product: backendProduct }
  }
  return { ok: false, permanent: true, error: `Cannot determine backend subscription for "${productName} — ${planLabel}" (no matching type, no usable duration)` }
}

// ---------- Key recovery: ensure-key -> reveal ----------
// Returns plaintext key or null. Only called in a verified fulfillment context.
export const recoverCustomerKey = async (env: Env, discordId: string): Promise<{ key: string | null; keyId: string | null; error?: string }> => {
  try {
    const ensured: any = await ensureKey(env, discordId)
    const keyId = ensured?.keyId || ensured?.key_id || ensured?.id || ensured?.key?.id || null
    if (!keyId) return { key: null, keyId: null, error: 'ensure-key returned no keyId' }
    const rev = await revealKey(env, String(keyId))
    if (rev.ok && rev.json?.key) return { key: String(rev.json.key), keyId: String(keyId) }
    return { key: null, keyId: String(keyId), error: `reveal failed: HTTP ${rev.status} ${rev.raw}` }
  } catch (e) {
    return { key: null, keyId: null, error: e instanceof Error ? e.message : String(e) }
  }
}

// ---------- Shared role sync from backend truth ----------
export const syncRoleFromBackend = async (env: Env, discordId: string): Promise<{ ok: boolean; eligible?: boolean; error?: string }> => {
  const s = await getDiscordSettings(env)
  if (!s.guildId || !s.subscriptionRoleId || !discordId) return { ok: false, error: 'Discord role not configured' }
  try {
    const { customer } = await getCustomer(env, discordId)
    const eligible = backendEligible(customer)
    const path = `/guilds/${s.guildId}/members/${discordId}/roles/${s.subscriptionRoleId}`
    if (eligible) {
      await discordFetch(env, path, { method: 'PUT' })
    } else {
      // Only remove if no active D1 grant also needs the role (manual grants,
      // /giveaccess) — backend governs purchased subscriptions.
      const stillNeeded: any = await env.DB.prepare(
        `SELECT COUNT(*) as c FROM grants WHERE member_id = ? AND role_id = ? AND revoked = 0 AND disabled = 0 AND expires_at > ?`
      ).bind(discordId, s.subscriptionRoleId, Math.floor(Date.now() / 1000)).first()
      if (!(stillNeeded?.c > 0)) {
        await discordFetch(env, path, { method: 'DELETE' }).catch(() => {})
      }
    }
    return { ok: true, eligible }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

// Mirror backend subscriptions into the grants table so /grants and the
// admin Grants page stay consistent. Called once per order after
// fulfillment with the live customer record — expires_at comes from the
// backend, never guessed.
//
// Matching order: the persisted backend_subscription_id is authoritative;
// normalized typeName equality and containment are fallbacks for rows
// fulfilled before the id was stored. A fulfilled item whose subscription
// cannot be matched is reported — never silently skipped.
const mirrorGrantsFromBackend = async (env: Env, order: any) => {
  const unmatched: string[] = []
  try {
    const { customer } = await getCustomer(env, String(order.discord_member_id))
    const subs: any[] = Array.isArray(customer?.subscriptions) ? customer.subscriptions : []
    if (!subs.length) return { ok: false, error: 'Backend customer has no subscriptions to mirror', unmatched }

    const items = (await env.DB.prepare(
      'SELECT * FROM order_items WHERE order_id = ? AND fulfillment_status = \'fulfilled\''
    ).bind(order.id).all<any>()).results

    const s = await getDiscordSettings(env)
    for (const item of items) {
      const label = norm(String(item.plan_label || ''))
      const sub =
        // 1. Exact backend subscription id stored at fulfillment time.
        (item.backend_subscription_id
          ? subs.find((x: any) => String(x?.id || '') === String(item.backend_subscription_id))
          : null) ||
        // 2. Normalized typeName equality, then containment in EITHER
        //    direction (covers catalog types, custom typeNames truncated
        //    at 80 chars, and plan labels longer than the type name).
        subs.find((x: any) => norm(String(x?.typeName || '')) === label && label) ||
        subs.find((x: any) => {
          const t = norm(String(x?.typeName || ''))
          return t && label && (t.includes(label) || label.includes(t))
        }) || null
      if (!sub) { unmatched.push(`${item.product_name || item.product_id} — ${item.plan_label || item.plan_id}`); continue }
      const lifetime = !!sub?.lifetime
      const expiresAt = lifetime ? LIFETIME_EXPIRY
        : sub?.expiresAt ? Math.floor(new Date(sub.expiresAt).getTime() / 1000)
        : null
      if (expiresAt == null) { unmatched.push(`${item.plan_label || item.plan_id} (no expiry)`); continue }

      const existing: any = await env.DB.prepare(
        `SELECT * FROM grants WHERE member_id = ? AND order_id = ? AND plan_label = ? AND revoked = 0 ORDER BY expires_at DESC LIMIT 1`
      ).bind(String(order.discord_member_id), order.id, item.plan_label).first()

      if (existing) {
        await env.DB.prepare('UPDATE grants SET expires_at = ? WHERE id = ?')
          .bind(Math.max(existing.expires_at, expiresAt), existing.id).run()
      } else {
        await env.DB.prepare(
          `INSERT INTO grants (member_id, discord_user, product_id, product_name, plan_id, plan_label, role_id, order_id, starts_at, expires_at, added_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          String(order.discord_member_id), order.discord || null, item.product_id, item.product_name || '',
          item.plan_id, item.plan_label, s.subscriptionRoleId || null, order.id,
          Math.floor(Date.now() / 1000), expiresAt, 'license-backend'
        ).run()
      }
    }
    return { ok: unmatched.length === 0, unmatched }
  } catch (e) {
    console.error('grant mirror failed:', e)
    return { ok: false, error: e instanceof Error ? e.message : String(e), unmatched }
  }
}

// ---------- DM delivery ----------
export const sendLicenseDM = async (env: Env, discordId: string, lines: string[]): Promise<{ ok: boolean; error?: string }> => {
  try {
    const dm: any = await discordFetch(env, '/users/@me/channels', {
      method: 'POST',
      body: JSON.stringify({ recipient_id: discordId }),
    })
    if (!dm?.id) return { ok: false, error: 'Could not open DM channel' }
    await discordFetch(env, `/channels/${dm.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: lines.join('\n').slice(0, 1900) }),
    })
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

// ---------- Main fulfillment ----------
// Idempotent per order item via atomic fulfillment_status transitions and
// stable externalIds. The backend additionally dedupes on externalId.
export const fulfillOrder = async (env: Env, orderId: string, actor?: { id?: string; name?: string }) => {
  if (!licenseConfigured(env)) {
    return { ok: false, error: 'License backend is not configured (API_BASE / WEBHOOK_SECRET / BOT_API_KEY missing)' }
  }

  const order: any = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first()
  if (!order) return { ok: false, error: 'Order not found' }
  if (order.status !== 'paid') return { ok: false, error: `Order is ${order.status}, not paid` }
  if (!order.discord_member_id || !order.discord_verified_at) {
    return { ok: false, error: 'Order has no OAuth-verified Discord identity — customer must verify Discord first' }
  }

  // Mark order-level fulfillment in progress (best effort; per-item CAS is authoritative)
  await env.DB.prepare(
    `UPDATE orders SET license_status = 'processing', fulfillment_claim = ?, fulfillment_claim_at = unixepoch() WHERE id = ?`
  ).bind(`${actor?.id || 'system'}:${Date.now()}`, orderId).run()

  // Every order gets real order_items rows — synthesize one for legacy
  // orders so fulfillment state is always tracked per item.
  let list: any[] = (await env.DB.prepare(
    'SELECT * FROM order_items WHERE order_id = ? ORDER BY id'
  ).bind(orderId).all<any>()).results

  if (!list.length) {
    const full: any = await env.DB.prepare(
      `SELECT o.*, p.name as product_name, pl.label as plan_label
       FROM orders o JOIN products p ON o.product_id = p.id JOIN plans pl ON o.plan_id = pl.id
       WHERE o.id = ?`
    ).bind(orderId).first()
    await env.DB.prepare(
      `INSERT INTO order_items (order_id, product_id, plan_id, quantity, price_cents, product_name, plan_label)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(orderId, order.product_id, order.plan_id, Math.max(1, order.quantity || 1), order.amount_cents || 0,
      full?.product_name || '', full?.plan_label || '').run()
    list = (await env.DB.prepare(
      'SELECT * FROM order_items WHERE order_id = ? ORDER BY id'
    ).bind(orderId).all<any>()).results
  }

  const results: any[] = []

  for (const item of list) {
    results.push(await fulfillItem(env, order, item))
  }

  // Order-level status from item results. 'processing' wins over 'fulfilled'
  // when another worker is still mid-flight on some items.
  const failed = results.filter(r => !r.ok)
  const fulfilledCount = results.filter(r => r.ok).length
  const anyProcessing = results.some(r => r.status === 'processing')
  const licenseStatus = anyProcessing ? 'processing'
    : failed.length === 0 ? 'fulfilled'
    : fulfilledCount > 0 ? 'partial'
    : failed.every(r => r?.permanent) ? 'unsupported' : 'failed'

  await env.DB.prepare(
    `UPDATE orders SET license_status = ?, license_fulfilled_at = CASE WHEN ? = 'fulfilled' THEN unixepoch() ELSE license_fulfilled_at END, updated_at = unixepoch() WHERE id = ?`
  ).bind(licenseStatus, licenseStatus, orderId).run()

  // DM the customer once with every delivered key (only newly fulfilled units
  // are messaged here; retry path resends all).
  if (fulfilledCount > 0) {
    await deliverOrderDM(env, order, { onlyPending: true })
  }

  // Mirror fulfilled subscriptions into grants (real backend expiries).
  // A mirror failure means D1 grants and the backend disagree — report it
  // instead of claiming a clean success; the Confirm License retry re-runs
  // the (idempotent) mirror.
  let grantsError: string | null = null
  if (fulfilledCount > 0) {
    const mirror = await mirrorGrantsFromBackend(env, order)
    if (!mirror.ok) {
      grantsError = mirror.error
        || `Grant mirror incomplete — unmatched: ${(mirror.unmatched || []).join('; ') || 'unknown'}`
      console.error(`grant mirror incomplete for order ${orderId}:`, grantsError)
    }
  }

  // Role sync from backend truth (best effort — never fails fulfillment)
  try { await syncRoleFromBackend(env, order.discord_member_id) } catch { /* logged inside */ }

  return {
    ok: failed.length === 0,
    licenseStatus,
    fulfilled: fulfilledCount,
    failed: failed.length,
    errors: failed.map(f => f.error).filter(Boolean),
    results,
    grantsError,
  }
}

// Fulfill one order_items row. The backend has ONE Key per Discord account:
// quantity>1 means repeated purchases of the same plan, each extending the
// same subscription — so every unit gets its own stable externalId, but the
// row stores the customer's single key once.
const fulfillItem = async (env: Env, order: any, item: any) => {
  const rowId = item.id
  const qty = Math.max(1, Math.floor(Number(item.quantity) || 1))
  const baseExternalId = `order_${order.short_id || order.id.slice(0, 8)}_item_${rowId}`

  // Atomic claim — concurrent Confirm License clicks can't both proceed
  const claim = await env.DB.prepare(
    `UPDATE order_items SET fulfillment_status = 'processing', fulfillment_error = NULL
     WHERE id = ? AND fulfillment_status IN ('pending','failed')`
  ).bind(rowId).run()
  const changes = (claim as any)?.meta?.changes ?? 0
  if (!changes) {
    const cur: any = await env.DB.prepare('SELECT fulfillment_status FROM order_items WHERE id = ?').bind(rowId).first()
    if (cur?.fulfillment_status === 'fulfilled') return { ok: true, already: true, status: 'fulfilled', item: rowId }
    if (cur?.fulfillment_status === 'processing') return { ok: true, already: true, status: 'processing', item: rowId }
    return { ok: false, retryable: true, error: `Item is ${cur?.fulfillment_status}`, item: rowId }
  }

  const setRow = (status: string, fields: Record<string, any>) => {
    const cols = ['fulfillment_status = ?']
    const vals: any[] = [status]
    for (const [k, v] of Object.entries(fields)) { cols.push(`${k} = ?`); vals.push(v) }
    vals.push(rowId)
    return env.DB.prepare(`UPDATE order_items SET ${cols.join(', ')} WHERE id = ?`).bind(...vals).run()
  }

  const spec = await buildSubscriptionSpec(env, item)
  if (!spec.ok) {
    await setRow(spec.permanent ? 'unsupported' : 'failed', { fulfillment_error: String(spec.error).slice(0, 400) })
    return { ok: false, permanent: !!spec.permanent, error: spec.error, item: rowId }
  }

  let plaintext: string | null = null
  let keyId: string | null = null
  let subId: string | null = null
  let lastError = ''

  for (let unit = 0; unit < qty; unit++) {
    const externalId = unit === 0 ? baseExternalId : `${baseExternalId}_u${unit}`
    const r = await purchaseUnit(env, order, item, spec, externalId)
    if (!r.ok) {
      lastError = r.error || 'purchase failed'
      await setRow('failed', { fulfillment_error: lastError.slice(0, 400) })
      return { ok: false, permanent: !!r.permanent, retryable: !r.permanent, error: lastError, item: rowId, externalId }
    }
    if (r.key) plaintext = r.key
    if (r.keyId) keyId = r.keyId
    if (r.subscriptionId) subId = r.subscriptionId
  }

  // All units accepted — make sure we hold the plaintext key
  if (!plaintext) {
    const rec = await recoverCustomerKey(env, String(order.discord_member_id))
    plaintext = rec.key
    keyId = keyId || rec.keyId
    if (!plaintext) {
      await setRow('failed', { fulfillment_error: `Key unavailable after purchase: ${rec.error || 'unrecoverable'}`.slice(0, 400) })
      return { ok: false, retryable: true, error: 'Key unavailable after purchase', item: rowId }
    }
  }

  const enc = await encryptKey(env, plaintext)
  await setRow('fulfilled', {
    external_id: baseExternalId,
    license_key: enc,
    key_id: keyId,
    backend_subscription_id: subId,
    delivery_status: 'pending',
    fulfillment_error: null,
    fulfilled_at: Math.floor(Date.now() / 1000),
  })

  return { ok: true, item: rowId }
}

// One signed purchase webhook call + response normalization.
const purchaseUnit = async (env: Env, order: any, item: any, spec: any, externalId: string) => {
  const payload: any = {
    externalId,
    discordId: String(order.discord_member_id),
    product: spec.product,
    provider: 'spofex',
    amount: (item.price_cents || 0) / 100,
    currency: 'USD',
    discordUsername: order.discord || undefined,
    ...spec.spec,
  }

  let res: any
  try {
    res = await signedWebhookPost(env, '/webhooks/purchase', payload)
  } catch (e) {
    return { ok: false, retryable: true, error: `Network error: ${e instanceof Error ? e.message : e}` }
  }

  // 201 — fresh fulfillment (new_key or extended)
  if (res.status === 201 && res.json?.ok) {
    let key: string | null = res.json.key ? String(res.json.key) : null
    let recKeyId: string | null = null
    if (!key) {
      const rec = await recoverCustomerKey(env, String(order.discord_member_id))
      key = rec.key
      recKeyId = rec.keyId
      if (!key) {
        return { ok: false, retryable: true, error: `Backend accepted but key unavailable: ${rec.error || 'no escrow'}` }
      }
    }
    return {
      ok: true,
      key,
      keyId: recKeyId,
      subscriptionId: res.json.subscription?.id ? String(res.json.subscription.id) : null,
    }
  }

  // 200 duplicate — backend already processed this externalId; recover the key
  if (res.status === 200 && res.json?.duplicate) {
    const rec = await recoverCustomerKey(env, String(order.discord_member_id))
    if (rec.key) return { ok: true, key: rec.key, keyId: rec.keyId, subscriptionId: null, duplicate: true }
    return { ok: false, retryable: true, error: `Duplicate webhook, key recovery failed: ${rec.error || 'unrecoverable'}` }
  }

  const errMsg = `HTTP ${res.status}: ${(res.json?.message || res.json?.error || res.raw || '').slice(0, 300)}`
  const permanent = [400, 401, 403, 404, 422].includes(res.status)
  return { ok: false, permanent, retryable: !permanent, error: errMsg }
}

// ---------- Delivery ----------
// Sends one DM per order containing every fulfilled item's key.
// delivery_status is tracked per item; failure never undoes fulfillment.
export const deliverOrderDM = async (env: Env, order: any, opts?: { onlyPending?: boolean }) => {
  if (!order?.discord_member_id) return { ok: false, error: 'No verified Discord identity' }

  const items = await getOrderItems(env, order.id)
  const rows = items?.length ? items : await env.DB.prepare(
    `SELECT * FROM order_items WHERE order_id = ?`
  ).bind(order.id).all<any>().then(r => r.results)

  const deliverable = (rows || []).filter((i: any) =>
    i.fulfillment_status === 'fulfilled' && i.license_key &&
    (!opts?.onlyPending || i.delivery_status !== 'sent')
  )
  if (!deliverable.length) return { ok: true, sent: 0 }

  const lines: string[] = [
    `🔑 **Your license is ready — Order ${order.short_id || order.id}**`,
    '',
  ]

  // Enrich each item with live backend subscription status/expiry.
  let subs: any[] = []
  try {
    const { customer } = await getCustomer(env, String(order.discord_member_id))
    subs = Array.isArray(customer?.subscriptions) ? customer.subscriptions : []
  } catch { /* best-effort — DM still sends key + plan */ }

  for (const i of deliverable) {
    const key = await decryptKey(env, i.license_key)
    if (!key) {
      await env.DB.prepare(`UPDATE order_items SET delivery_status = 'failed', delivery_error = 'key decrypt failed' WHERE id = ?`).bind(i.id).run()
      continue
    }
    const label = norm(String(i.plan_label || ''))
    const sub = subs.find((x: any) => norm(String(x?.typeName || '')) === label)
      || subs.find((x: any) => label && norm(String(x?.typeName || '')).includes(label))
    let detail = ''
    if (sub) {
      const st = String(sub.status || '')
      if (sub.lifetime) detail = ' · never expires'
      else if (sub.expiresAt) {
        const ts = Math.floor(new Date(sub.expiresAt).getTime() / 1000)
        if (Number.isFinite(ts)) detail = ` · ends <t:${ts}:F> (<t:${ts}:R>)`
      }
      if (st && st !== 'active') detail += ` · status: ${st}`
    }
    lines.push(`• **${i.product_name} — ${i.plan_label}**${detail}`, `  \`${key}\``)
  }
  lines.push('', 'Activate it in the launcher with your license key or Discord account. Keep this key private.')

  const dm = await sendLicenseDM(env, String(order.discord_member_id), lines)
  const status = dm.ok ? 'sent' : 'failed'
  const err = dm.ok ? null : (dm.error || 'DM failed').slice(0, 300)
  for (const i of deliverable) {
    await env.DB.prepare(`UPDATE order_items SET delivery_status = ?, delivery_error = ? WHERE id = ?`)
      .bind(status, err, i.id).run()
  }
  return { ok: dm.ok, sent: deliverable.length, error: dm.error }
}

// Admin retry for DM delivery
export const retryDelivery = async (env: Env, orderId: string) => {
  const order: any = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first()
  if (!order) return { ok: false, error: 'Order not found' }
  if (order.license_status !== 'fulfilled' && order.license_status !== 'partial') {
    return { ok: false, error: 'No fulfilled licenses to deliver' }
  }
  return deliverOrderDM(env, order)
}

// ---------- Admin manual grant (/giveaccess) ----------
// Uses the SAME backend purchase webhook as orders: one reusable key per
// Discord customer, shared extension rules, backend as source of truth.
// Idempotency: the D1 grant row carries license_status + a deterministic
// externalId (giveaccess_{grantId}_{expiresAt}) — a retried step replays
// the same externalId and the backend dedupes it; a genuinely new grant
// (new row or changed expiry) gets a new externalId and extends properly.

// One signed purchase call for a manual grant. Returns normalized result.
const grantPurchaseCall = async (env: Env, opts: {
  externalId: string; discordId: string; discordUsername?: string;
  productName: string; planLabel: string; planId: number; productId?: string | number | null;
}): Promise<any> => {
  const spec = await buildSubscriptionSpec(env, {
    product_name: opts.productName,
    plan_label: opts.planLabel,
    plan_id: opts.planId,
    product_id: opts.productId,
  })
  if (!spec.ok) {
    return { ok: false, permanent: !!spec.permanent, error: String(spec.error) }
  }

  const payload: any = {
    externalId: opts.externalId,
    discordId: opts.discordId,
    product: spec.product,
    provider: 'spofex',
    amount: 0,
    currency: 'USD',
    discordUsername: opts.discordUsername || undefined,
    ...spec.spec,
  }

  let res: any
  try {
    res = await signedWebhookPost(env, '/webhooks/purchase', payload)
  } catch (e) {
    return { ok: false, retryable: true, error: `Network error: ${e instanceof Error ? e.message : e}` }
  }

  // 201 — accepted (new_key or extended). key may be null for repeat
  // customers without escrow — recover via ensure-key + reveal.
  if (res.status === 201 && res.json?.ok) {
    let key: string | null = res.json.key ? String(res.json.key) : null
    let keyId: string | null = null
    if (!key) {
      const rec = await recoverCustomerKey(env, opts.discordId)
      key = rec.key
      keyId = rec.keyId
    }
    return {
      ok: true,
      kind: String(res.json.kind || ''),
      key,
      keyId,
      keyPreview: res.json.keyPreview || null,
      subscription: res.json.subscription || null,
      duplicate: false,
    }
  }

  // 200 duplicate — same externalId already processed; recover the key so
  // the DM/admin report still reflect reality.
  if (res.status === 200 && res.json?.duplicate) {
    const rec = await recoverCustomerKey(env, opts.discordId)
    return {
      ok: true,
      kind: String(res.json.kind || 'extended'),
      key: rec.key,
      keyId: rec.keyId,
      keyPreview: res.json.keyPreview || null,
      subscription: null,
      duplicate: true,
    }
  }

  const errMsg = `HTTP ${res.status}: ${(res.json?.message || res.json?.error || res.raw || '').slice(0, 300)}`
  const permanent = [400, 401, 403, 404, 422].includes(res.status)
  return { ok: false, permanent, retryable: !permanent, error: errMsg }
}

// DM the granted customer — mirrors the purchase DM style. If the
// plaintext key is unavailable (no escrow), point them at the License
// Center panel instead of ever sending null/undefined.
const sendGrantDM = async (env: Env, discordId: string, opts: {
  productName: string; planLabel: string; key: string | null;
  subscription: any;
}) => {
  const typeName = String(opts.subscription?.typeName || opts.planLabel || 'Subscription')
  let detail = ''
  if (opts.subscription?.lifetime) detail = ' · never expires'
  else if (opts.subscription?.expiresAt) {
    const ts = Math.floor(new Date(opts.subscription.expiresAt).getTime() / 1000)
    if (Number.isFinite(ts)) detail = ` · ends <t:${ts}:F> (<t:${ts}:R>)`
  }
  const st = String(opts.subscription?.status || '')
  if (st && !['active', 'pending'].includes(st)) detail += ` · status: ${st}`

  const lines: string[] = [
    `🎁 **Access granted — ${opts.productName}**`,
    '',
    `• **${opts.productName} — ${typeName}**${detail}`,
  ]
  if (opts.key) {
    lines.push(`  \`${opts.key}\``)
  } else {
    lines.push('  _Your license key is waiting in the License Center — click **My License** there to view it._')
  }
  lines.push('', 'Activate it in the launcher with your license key or Discord account. Keep this key private.')
  return sendLicenseDM(env, discordId, lines)
}

// Orchestrates the backend license step for one D1 grant row.
// Safe to call once per grant; CAS + deterministic externalId make
// concurrent/retried invocations no-ops or backend-deduped replays.
export const processGiveAccessLicense = async (env: Env, opts: {
  grantId: number; memberId: string; memberName?: string;
  productName: string; planLabel: string; planId: number; expiresAt: number;
  productId?: string | number | null;
}): Promise<any> => {
  if (!licenseConfigured(env)) {
    return { ok: false, skipped: true, error: 'License backend is not configured' }
  }

  const externalId = `giveaccess_${opts.grantId}_${opts.expiresAt}`

  // Atomic claim — 'done' and fresh 'processing' are excluded; stale
  // 'processing' (>10 min) may be reclaimed after a crashed run.
  const claim = await env.DB.prepare(
    `UPDATE grants SET license_status = 'processing', license_external_id = ?, license_error = NULL, license_at = unixepoch()
     WHERE id = ? AND (license_status IS NULL OR license_status = 'failed'
       OR (license_status = 'processing' AND license_at < unixepoch() - 600))`
  ).bind(externalId, opts.grantId).run()
  const claimed = ((claim as any)?.meta?.changes ?? 0) > 0
  if (!claimed) {
    const cur: any = await env.DB.prepare('SELECT license_status FROM grants WHERE id = ?').bind(opts.grantId).first()
    return {
      ok: cur?.license_status === 'done',
      already: true,
      licenseStatus: cur?.license_status || 'none',
      externalId,
    }
  }

  const fail = async (error: string, permanent = false) => {
    await env.DB.prepare(
      `UPDATE grants SET license_status = 'failed', license_error = ?, license_at = unixepoch() WHERE id = ?`
    ).bind(String(error).slice(0, 400), opts.grantId).run()
    return { ok: false, error, permanent }
  }

  const r = await grantPurchaseCall(env, {
    externalId,
    discordId: opts.memberId,
    discordUsername: opts.memberName,
    productName: opts.productName,
    planLabel: opts.planLabel,
    planId: opts.planId,
    productId: opts.productId,
  })
  if (!r.ok) return fail(r.error || 'License grant failed', !!r.permanent)

  // For duplicate replays the purchase response has no subscription — pull
  // the live customer record so the DM/admin see real expiry/status.
  let subscription = r.subscription
  if (!subscription) {
    try {
      const { customer } = await getCustomer(env, opts.memberId)
      const subs: any[] = Array.isArray(customer?.subscriptions) ? customer.subscriptions : []
      const label = norm(String(opts.planLabel || ''))
      subscription = subs.find((x: any) => norm(String(x?.typeName || '')) === label)
        || subs.find((x: any) => label && norm(String(x?.typeName || '')).includes(label))
        || null
    } catch { /* DM falls back to plan label */ }
  }

  // DM the customer (best effort — never rolls back the grant)
  let dm: { ok: boolean; error?: string } = { ok: false, error: 'not attempted' }
  try {
    dm = await sendGrantDM(env, opts.memberId, {
      productName: opts.productName,
      planLabel: opts.planLabel,
      key: r.key,
      subscription,
    })
  } catch (e) {
    dm = { ok: false, error: e instanceof Error ? e.message : String(e) }
  }

  await env.DB.prepare(
    `UPDATE grants SET license_status = 'done', license_error = NULL, license_at = unixepoch() WHERE id = ?`
  ).bind(opts.grantId).run()

  return {
    ok: true,
    kind: r.kind,
    key: r.key,
    keyPreview: r.keyPreview,
    duplicate: !!r.duplicate,
    subscription,
    dmOk: dm.ok,
    dmError: dm.ok ? null : (dm.error || 'DM failed'),
  }
}
