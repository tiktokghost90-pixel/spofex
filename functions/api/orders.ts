import type { Env } from '../../types/env'
import { checkRateLimit, getClientIP } from './utils/rate-limit'
import { getDiscordSettings, findMemberByUsername, postOrderToDiscord } from './discord/lib'

export async function onRequestPost({ request, env }: { request: Request; env: Env }) {
  try {
    const ip = getClientIP(request)
    
    // Rate limiting: 10 orders per minute per IP
    if (!checkRateLimit(ip, 10, 60000)) {
      return new Response(JSON.stringify({ error: 'Too many requests' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    const body: any = await request.json()
    const { product_id, plan_id, discord, email, payment_method, tx_id, coupon_code, amount } = body
    const proofUrl = typeof body.proof_url === 'string' && body.proof_url.startsWith('/api/proof/') ? body.proof_url : null
    const quantity = Math.floor(Number(body.quantity) || 1)

    // Validate required fields
    if (!product_id || !plan_id || !discord || !payment_method) {
      return new Response(JSON.stringify({ error: 'Missing required fields' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    if (quantity < 1 || quantity > 10) {
      return new Response(JSON.stringify({ error: 'Invalid quantity' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Discord server membership check (when enabled)
    const discordCfg = await getDiscordSettings(env)
    let discordMemberId: string | null = null
    if (discordCfg.requireMember && payment_method !== 'other') {
      if (!discordCfg.guildId) {
        return new Response(JSON.stringify({ error: 'Server membership check is not configured' }), {
          status: 500, headers: { 'Content-Type': 'application/json' }
        })
      }
      // Stricter limits on the member lookup to prevent username enumeration
      if (!checkRateLimit(`member:${ip}`, 10, 60000) || !checkRateLimit(`member:${discordCfg.guildId}:${discord.trim().toLowerCase()}`, 5, 60000)) {
        return new Response(JSON.stringify({ error: 'Too many requests' }), {
          status: 429, headers: { 'Content-Type': 'application/json' }
        })
      }
      try {
        const member = await findMemberByUsername(env, discordCfg.guildId, discord)
        if (!member?.user?.id) {
          return new Response(JSON.stringify({ error: 'not_in_server' }), {
            status: 403, headers: { 'Content-Type': 'application/json' }
          })
        }
        discordMemberId = member.user.id
      } catch (e) {
        console.error('Member lookup failed:', e)
        return new Response(JSON.stringify({ error: 'Could not verify server membership, try again' }), {
          status: 502, headers: { 'Content-Type': 'application/json' }
        })
      }
    }

    // Get plan details from database (never trust browser)
    const plan = await env.DB.prepare(
      'SELECT p.*, prod.name as product_name FROM plans p JOIN products prod ON p.product_id = prod.id WHERE p.id = ? AND p.visible = 1 AND prod.visible = 1'
    ).bind(plan_id).first<any>()

    if (!plan) {
      return new Response(JSON.stringify({ error: 'Plan not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Verify amount matches server-side price (price × quantity)
    const expectedAmount = plan.price_cents * quantity
    if (amount && Math.abs(amount * 100 - expectedAmount) > 1) {
      return new Response(JSON.stringify({ error: 'Invalid amount' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Check stock availability
    const stockResult = await env.DB.prepare(
      'SELECT COUNT(*) as count FROM codes WHERE plan_id = ? AND status = "available"'
    ).bind(plan_id).first<any>()

    const availableStock = stockResult?.count || 0
    if (availableStock < quantity) {
      return new Response(JSON.stringify({ error: 'Out of stock' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Apply coupon discount if provided (validate on server)
    let discountAmount = 0
    if (coupon_code) {
      const coupon = await env.DB.prepare(
        'SELECT * FROM coupons WHERE code = ? AND active = 1'
      ).bind(coupon_code).first<any>()
      
      if (coupon) {
        discountAmount = Math.floor(plan.price_cents * quantity * (coupon.discount_percent / 100))
      }
    }

    const amountCents = plan.price_cents * quantity - discountAmount

    // Check for duplicate transaction ID with UNIQUE constraint
    if (tx_id) {
      try {
        const existingOrder = await env.DB.prepare(
          'SELECT id FROM orders WHERE tx_id = ?'
        ).bind(tx_id).first<any>()

        if (existingOrder) {
          return new Response(JSON.stringify({ error: 'Transaction ID already used' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' }
          })
        }
      } catch (error) {
        // UNIQUE constraint violation
        return new Response(JSON.stringify({ error: 'Transaction ID already used' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        })
      }
    }

    // Generate cryptographically secure order ID and token
    const orderId = crypto.randomUUID()
    const orderToken = crypto.randomUUID() + crypto.randomUUID()

    // Create order in database
    await env.DB.prepare(
      `INSERT INTO orders (id, email, discord, discord_member_id, product_id, plan_id, quantity, amount_cents, payment_method, tx_id, coupon_code, discount_amount, status, order_token, proof_image_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    ).bind(
      orderId,
      email || null,
      discord,
      discordMemberId,
      plan.product_id,
      plan_id,
      quantity,
      amountCents,
      payment_method,
      tx_id || null,
      coupon_code || null,
      discountAmount,
      orderToken,
      proofUrl
    ).run()

    // Short human-friendly order number (BH-0001) — UUID stays internal.
    // Wrapped so orders still work if migration 0008 hasn't been applied yet.
    let shortId = ''
    try {
      const row = await env.DB.prepare('SELECT rowid FROM orders WHERE id = ?').bind(orderId).first<any>()
      shortId = `BH-${String(row?.rowid || 0).padStart(4, '0')}`
      await env.DB.prepare('UPDATE orders SET short_id = ? WHERE id = ?').bind(shortId, orderId).run()
    } catch (e) {
      console.error('short_id assignment failed (migration 0008 pending?):', e)
    }

    // Notify Discord via the bot (order message with Accept/Reject buttons)
    try {
      const absoluteProof = proofUrl ? new URL(proofUrl, request.url).href : null
      await postOrderToDiscord(env, orderId, absoluteProof)
    } catch (e) {
      console.error('Discord notification failed:', e)
    }

    return new Response(JSON.stringify({
      success: true,
      order_id: orderId,
      order_number: shortId || orderId,
      order_token: orderToken,
      amount: amountCents / 100,
      status: 'pending'
    }), {
      headers: { 'Content-Type': 'application/json' }
    })

  } catch (error) {
    console.error('Error creating order:', error)
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    })
  }
}
