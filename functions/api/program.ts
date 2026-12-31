import type { Env } from '../types/env'

// ---------- Public program binaries (Executor / Spoofer) ----------
// Streams release EXEs from R2 at releases/<product>.exe. These are the
// artifact URLs registered in backend program releases; launchers verify
// SHA-256 + RSA signature from the release manifest, so the transport
// only needs to be a stable https URL.
const PRODUCTS = new Set(['executor', 'spoofer'])

export const onRequestGet = async ({
  params,
  env,
}: {
  params: { product: string }
  env: Env
}) => {
  const product = String(params.product || '')
  if (!PRODUCTS.has(product)) {
    return new Response(JSON.stringify({ error: 'Unknown product' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    })
  }
  try {
    const obj = await env.PROOFS.get(`releases/${product}.exe`)
    if (!obj) {
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(obj.body, {
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(obj.size),
        'cache-control': 'public, max-age=300',
        'content-disposition': `attachment; filename="${product}.exe"`,
        'x-content-type-options': 'nosniff',
      },
    })
  } catch {
    return new Response(JSON.stringify({ error: 'File unavailable' }), {
      status: 502,
      headers: { 'content-type': 'application/json' },
    })
  }
}
