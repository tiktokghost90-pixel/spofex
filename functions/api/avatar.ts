import type { Env } from '../types/env'

// ---------- Public website profile picture ----------
// Streams the admin-uploaded avatar from R2 (key: avatar/profile).
// Revalidation-friendly caching so replacements appear on next load.
export const AVATAR_R2_KEY = 'avatar/profile'

export const onRequestGet = async ({ env }: { env: Env }) => {
  try {
    const obj = await env.PROOFS.get(AVATAR_R2_KEY)
    if (!obj) {
      return new Response(JSON.stringify({ error: 'No avatar uploaded' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      })
    }
    const contentType = obj.httpMetadata?.contentType || 'image/png'
    return new Response(obj.body, {
      headers: {
        'content-type': contentType,
        'cache-control': 'public, max-age=0, must-revalidate',
        etag: obj.httpEtag || '',
        'x-content-type-options': 'nosniff',
      },
    })
  } catch {
    return new Response(JSON.stringify({ error: 'Image unavailable' }), {
      status: 502,
      headers: { 'content-type': 'application/json' },
    })
  }
}
