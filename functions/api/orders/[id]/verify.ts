import type { Env } from '../../../types/env'
import { checkRateLimit, getClientIP } from '../../utils/rate-limit'

// Only allow verified payment webhooks to mark orders as paid
export async function onRequestPost({ request, env }: { request: Request; env: Env }) {
  try {
    const ip = getClientIP(request)
    
    // Rate limiting: 3 requests per minute per IP
    if (!checkRateLimit(ip, 3, 60000)) {
      return new Response(JSON.stringify({ error: 'Too many requests' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    const body: any = await request.json()
    const { tx_id, proof_image_url, order_id } = body

    if (!order_id) {
      return new Response(JSON.stringify({ error: 'Order ID required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Get order details
    const order = await env.DB.prepare(
      'SELECT * FROM orders WHERE id = ?'
    ).bind(order_id).first<any>()

    if (!order) {
      return new Response(JSON.stringify({ error: 'Order not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Verify payment method
    if (order.payment_method === 'binance') {
      // Verify Binance Pay webhook signature
      const isValid = await verifyBinanceWebhook(body, env)
      if (!isValid) {
        return new Response(JSON.stringify({ error: 'Invalid signature' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' }
        })
      }
    } else if (order.payment_method === 'usdt') {
      // Verify USDT on-chain transaction
      const isValid = await verifyUSDTTransaction(order, tx_id, env)
      if (!isValid) {
        return new Response(JSON.stringify({ error: 'Payment verification failed' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        })
      }
    } else {
      // Other payment methods require manual verification
      return new Response(JSON.stringify({ error: 'Manual verification required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Mark order as paid and assign code atomically
    const code = await env.DB.prepare(
      `UPDATE codes 
       SET status = 'sold', order_id = ?, sold_at = unixepoch() 
       WHERE id = (
         SELECT id FROM codes 
         WHERE plan_id = ? 
         AND status = 'available' 
         LIMIT 1
       )
       RETURNING code`
    ).bind(order_id, order.plan_id).first<any>()

    if (!code) {
      return new Response(JSON.stringify({ error: 'No codes available' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Update order status
    await env.DB.prepare(
      `UPDATE orders 
       SET status = 'paid', payment_status = 'paid', tx_id = ?, proof_image_url = ?, updated_at = unixepoch() 
       WHERE id = ?`
    ).bind(tx_id, proof_image_url, order_id).run()

    return new Response(JSON.stringify({
      success: true,
      status: 'paid',
      code: code.code
    }), {
      headers: { 'Content-Type': 'application/json' }
    })

  } catch (error) {
    console.error('Error verifying payment:', error)
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    })
  }
}

async function verifyBinanceWebhook(_body: any, _env: Env): Promise<boolean> {
  // TODO: Implement Binance Pay webhook signature verification
  // This should verify the signature using your Binance API secret
  // For now, return false to prevent unverified payments
  console.log('Binance webhook verification not implemented')
  return false
}

async function verifyUSDTTransaction(_order: any, _txId: string, _env: Env): Promise<boolean> {
  // TODO: Implement on-chain USDT verification
  // This should:
  // 1. Check transaction exists on blockchain
  // 2. Verify amount matches order.amount_cents
  // 3. Verify receiving address matches your USDT address
  // 4. Verify network matches (TRC20/ERC20/BEP20)
  // 5. Check transaction not already used
  
  console.log('USDT verification not implemented')
  return false
}
