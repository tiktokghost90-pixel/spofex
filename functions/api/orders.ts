import type { Env } from '../../types/env'
import { checkRateLimit, getClientIP } from './utils/rate-limit'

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
      `INSERT INTO orders (id, email, discord, product_id, plan_id, quantity, amount_cents, payment_method, tx_id, coupon_code, discount_amount, status, order_token, proof_image_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    ).bind(
      orderId,
      email || null,
      discord,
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

    // Send Discord webhook notification
    const settings = await env.DB.prepare(
      'SELECT key, value FROM settings WHERE key IN (?, ?, ?)'
    ).bind('discord_webhook', 'discord_username', 'admin_tag_name').all()

    const settingsMap = settings.results.reduce((acc: any, s: any) => {
      acc[s.key] = s.value
      return acc
    }, {})

    if (settingsMap.discord_webhook) {
      const webhookBody: any = {
        embeds: [{
          title: '🛒 New Order - RobRun',
          color: 99,
          fields: [
            { name: 'Product', value: plan.product_name, inline: true },
            { name: 'Plan', value: plan.label, inline: true },
            { name: 'Price', value: `$${(amountCents / 100).toFixed(2)}`, inline: true },
            { name: 'Discord', value: discord, inline: true },
            { name: 'Payment Method', value: payment_method, inline: true },
            { name: 'Order ID', value: orderId, inline: false },
          ],
          timestamp: new Date().toISOString()
        }]
      }

      if (proofUrl) {
        webhookBody.embeds[0].fields.push({
          name: 'Payment Receipt',
          value: `[View receipt](${new URL(proofUrl, request.url).href})`,
          inline: false,
        })
      }

      if (tx_id) {
        webhookBody.embeds[0].fields.push({
          name: 'Transaction ID',
          value: tx_id,
          inline: false,
        })
      }

      if (settingsMap.admin_tag_name) {
        webhookBody.content = `<@${settingsMap.admin_tag_name}> 🆕 New order received!`
      }

      await fetch(settingsMap.discord_webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(webhookBody)
      })
    }

    return new Response(JSON.stringify({
      success: true,
      order_id: orderId,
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
