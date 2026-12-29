import type { Env } from '../../types/env'
import { checkRateLimit, getClientIP } from './utils/rate-limit'
import { getDiscordSettings, findMemberByUsername, postOrderToDiscord } from './discord/lib'
import { readSession } from './discord/oauth'

const json = (body: any, status = 200) =>
  Response.json(body, { status, headers: { 'Content-Type': 'application/json' } })

export async function onRequestPost({ request, env }: { request: Request; env: Env }) {
  try {
    const ip = getClientIP(request)

    // Rate limiting: 10 orders per minute per IP
    if (!checkRateLimit(ip, 10, 60000)) {
      return json({ error: 'Too many requests' }, 429)
    }

    const body: any = await request.json()
    const { discord, email, payment_method, tx_id, coupon_code, amount } = body
    const proofUrl = typeof body.proof_url === 'string' && body.proof_url.startsWith('/api/proof/') ? body.proof_url : null

    // Normalize items: new clients send `items`, old clients send product_id/plan_id/quantity
    let rawItems: any[] = []
    if (Array.isArray(body.items) && body.items.length > 0) {
      rawItems = body.items
    } else if (body.product_id && body.plan_id) {
      rawItems = [{ product_id: body.product_id, plan_id: body.plan_id, quantity: body.quantity }]
    }
    if (!rawItems.length || rawItems.length > 20) {
      return json({ error: 'Missing required fields' }, 400)
    }

    // Validate + price every item server-side (never trust the browser)
    const items: any[] = []
    let expectedAmount = 0
    for (const raw of rawItems) {
      const planId = Math.floor(Number(raw.plan_id))
      const quantity = Math.floor(Number(raw.quantity) || 1)
      if (!raw.product_id || !planId || quantity < 1 || quantity > 10) {
        return json({ error: 'Invalid items' }, 400)
      }
      const plan = await env.DB.prepare(
        'SELECT p.*, prod.name as product_name FROM plans p JOIN products prod ON p.product_id = prod.id WHERE p.id = ? AND p.visible = 1 AND prod.visible = 1'
      ).bind(planId).first<any>()
      if (!plan || plan.product_id !== raw.product_id) {
        return json({ error: 'Plan not found' }, 404)
      }
      expectedAmount += plan.price_cents * quantity
      items.push({
        product_id: plan.product_id,
        product_name: plan.product_name,
        plan_id: planId,
        plan_label: plan.label,
        quantity,
        price_cents: plan.price_cents,
      })
    }

    // Verify client-sent total matches server-side subtotal (pre-discount)
    if (amount != null && Math.abs(Number(amount) * 100 - expectedAmount) > 1) {
      return json({ error: 'Invalid amount' }, 400)
    }

    if (!discord || !payment_method) {
      return json({ error: 'Missing required fields' }, 400)
    }

    // Discord server membership check (when enabled) — UX gate only.
    // Identity itself comes exclusively from the OAuth session cookie;
    // a guild-member lookup by username is never proof of identity.
    const discordCfg = await getDiscordSettings(env)
    const session = await readSession(env, request.headers.get('cookie'))
    if (discordCfg.requireMember && payment_method !== 'other') {
      if (!discordCfg.guildId) {
        return json({ error: 'Server membership check is not configured' }, 500)
      }
      // Stricter limits on the member lookup to prevent username enumeration
      if (!checkRateLimit(`member:${ip}`, 10, 60000) || !checkRateLimit(`member:${discordCfg.guildId}:${discord.trim().toLowerCase()}`, 5, 60000)) {
        return json({ error: 'Too many requests' }, 429)
      }
      try {
        // Verified OAuth identity wins; otherwise fall back to the typed
        // username for the membership gate only (never stored as identity).
        const lookupName = session?.uname || discord
        const member = await findMemberByUsername(env, discordCfg.guildId, lookupName)
        if (!member?.user?.id) {
          return json({ error: 'not_in_server' }, 403)
        }
      } catch (e) {
        console.error('Member lookup failed:', e)
        return json({ error: 'Could not verify server membership, try again' }, 502)
      }
    }

    // Apply coupon discount if provided. A supplied code that is unknown or
    // inactive is a hard error — never silently charge full price.
    let discountAmount = 0
    if (coupon_code) {
      const coupon = await env.DB.prepare(
        'SELECT * FROM coupons WHERE code = ? AND active = 1'
      ).bind(String(coupon_code).toUpperCase()).first<any>()
      if (!coupon) {
        return json({ error: 'Invalid or inactive coupon code' }, 400)
      }
      discountAmount = Math.floor(expectedAmount * (coupon.discount_percent / 100))
    }

    const amountCents = expectedAmount - discountAmount
    const totalQuantity = items.reduce((s, i) => s + i.quantity, 0)

    // Check for duplicate transaction ID
    if (tx_id) {
      const existingOrder = await env.DB.prepare(
        'SELECT id FROM orders WHERE tx_id = ?'
      ).bind(tx_id).first<any>()
      if (existingOrder) {
        return json({ error: 'Transaction ID already used' }, 400)
      }
    }

    // Generate cryptographically secure order ID and token
    const orderId = crypto.randomUUID()
    const orderToken = crypto.randomUUID() + crypto.randomUUID()
    const first = items[0]

    // One order row (first item fills the legacy single-item columns for
    // backward compatibility) + one order_items row per cart line.
    // Verified Discord identity comes only from the OAuth session cookie.
    // The typed username is stored as display info only.
    const discordMemberId: string | null = session?.id || null
    const discordVerifiedAt: number | null = session ? Math.floor(Date.now() / 1000) : null
    const discordDisplay = session?.uname || discord

    await env.DB.prepare(
      `INSERT INTO orders (id, email, discord, discord_member_id, discord_verified_at, product_id, plan_id, quantity, amount_cents, payment_method, tx_id, coupon_code, discount_amount, status, order_token, proof_image_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    ).bind(
      orderId,
      email || null,
      discordDisplay,
      discordMemberId,
      discordVerifiedAt,
      first.product_id,
      first.plan_id,
      totalQuantity,
      amountCents,
      payment_method,
      tx_id || null,
      coupon_code || null,
      discountAmount,
      orderToken,
      proofUrl
    ).run()

    const itemStmt = env.DB.prepare(
      `INSERT INTO order_items (order_id, product_id, plan_id, quantity, price_cents, product_name, plan_label)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    try {
      await env.DB.batch(items.map(i =>
        itemStmt.bind(orderId, i.product_id, i.plan_id, i.quantity, i.price_cents, i.product_name, i.plan_label)
      ))
    } catch (e) {
      // order_items table missing (migration pending) — order still valid,
      // legacy columns carry the first item.
      console.error('order_items insert failed:', e)
    }

    // Short human-friendly order number (BH-0001) — UUID stays internal.
    let shortId = ''
    try {
      const row = await env.DB.prepare('SELECT rowid FROM orders WHERE id = ?').bind(orderId).first<any>()
      shortId = `BH-${String(row?.rowid || 0).padStart(4, '0')}`
      await env.DB.prepare('UPDATE orders SET short_id = ? WHERE id = ?').bind(shortId, orderId).run()
    } catch (e) {
      console.error('short_id assignment failed (migration 0008 pending?):', e)
    }

    // One Discord message for the whole order
    try {
      const absoluteProof = proofUrl ? new URL(proofUrl, request.url).href : null
      await postOrderToDiscord(env, orderId, absoluteProof)
    } catch (e) {
      console.error('Discord notification failed:', e)
    }

    return json({
      success: true,
      order_id: orderId,
      order_number: shortId || orderId,
      order_token: orderToken,
      amount: amountCents / 100,
      status: 'pending',
    })
  } catch (error) {
    console.error('Error creating order:', error)
    return json({ error: 'Internal server error' }, 500)
  }
}
