import type { Env } from '../types/env'

// Public coupon validation — returns only whether the code is valid and its discount
export async function onRequestGet({ request, env }: { request: Request; env: Env }) {
  const code = new URL(request.url).searchParams.get('code')
  if (!code) return Response.json({ valid: false }, { status: 400 })

  const coupon = await env.DB.prepare(
    'SELECT discount_percent FROM coupons WHERE code = ? AND active = 1'
  ).bind(String(code).toUpperCase()).first<any>()

  if (!coupon) return Response.json({ valid: false })
  return Response.json({ valid: true, discount_percent: coupon.discount_percent })
}
