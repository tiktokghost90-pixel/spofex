import type { Env } from '../types/env'

export async function onRequestGet({ request, env }: { request: Request; env: Env }) {
  const url = new URL(request.url)
  const productId = url.searchParams.get('product')

  try {
    if (productId) {
      // Get specific product with plans
      const product = await env.DB.prepare(
        'SELECT * FROM products WHERE id = ? AND visible = 1 ORDER BY sort_order ASC'
      ).bind(productId).first<any>()

      if (!product) {
        return new Response(JSON.stringify({ error: 'Product not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' }
        })
      }

      const plans = await env.DB.prepare(
        'SELECT * FROM plans WHERE product_id = ? AND visible = 1 ORDER BY duration_value'
      ).bind(productId).all()

      // Get stock count for each plan
      const plansWithStock = await Promise.all(
        plans.results.map(async (plan: any) => {
          const stockResult = await env.DB.prepare(
            'SELECT COUNT(*) as count FROM codes WHERE plan_id = ? AND status = "available"'
          ).bind(plan.id).first<any>()
          return {
            ...plan,
            price: plan.price_cents / 100, // Convert cents to dollars
            stock: stockResult?.count || 0
          }
        })
      )

      return new Response(JSON.stringify({
        ...product,
        plans: plansWithStock
      }), {
        headers: { 'Content-Type': 'application/json' }
      })
    } else {
      // Get all products (manual sort_order first, then creation order)
      const products = await env.DB.prepare(
        'SELECT * FROM products WHERE visible = 1 ORDER BY sort_order ASC, created_at ASC'
      ).all()

      const productsWithPlans = await Promise.all(
        products.results.map(async (product: any) => {
          const plans = await env.DB.prepare(
            'SELECT * FROM plans WHERE product_id = ? AND visible = 1 ORDER BY duration_value'
          ).bind(product.id).all()

          const plansWithStock = await Promise.all(
            plans.results.map(async (plan: any) => {
              const stockResult = await env.DB.prepare(
                'SELECT COUNT(*) as count FROM codes WHERE plan_id = ? AND status = "available"'
              ).bind(plan.id).first<any>()
              return {
                ...plan,
                price: plan.price_cents / 100,
                stock: stockResult?.count || 0
              }
            })
          )

          return {
            ...product,
            plans: plansWithStock
          }
        })
      )

      return new Response(JSON.stringify({ products: productsWithPlans }), {
        headers: { 'Content-Type': 'application/json' }
      })
    }
  } catch (error) {
    console.error('Error fetching products:', error)
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    })
  }
}
