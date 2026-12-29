import type { Env } from '../types/env'
import { checkRateLimitD1, getClientIP } from './utils/rate-limit'

const MAX_SIZE = 5 * 1024 * 1024 // 5 MB
const ALLOWED = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

// Magic-byte sniffing — the declared MIME type alone is not trusted.
const matchesMagic = (type: string, b: Uint8Array): boolean => {
  const at = (i: number) => b[i]
  switch (type) {
    case 'image/png':
      return b.length > 8 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47
    case 'image/jpeg':
      return b.length > 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff
    case 'image/gif':
      return b.length > 6 && at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38
    case 'image/webp':
      return b.length > 12 && at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46
        && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50
    default:
      return false
  }
}

// POST /api/proof — upload a payment receipt image to R2, returns { key }.
// Abuse protection: per-IP limit via the D1-backed distributed limiter
// (falls back to per-isolate limiting if the rate_limits table is absent),
// strict MIME + magic-byte validation, and the existing 5 MB cap.
// Uploads intentionally are NOT bound to an order token: customers upload
// the receipt BEFORE the order exists, so no valid token is available yet.
export async function onRequestPost({ request, env }: { request: Request; env: Env }) {
  try {
    const ip = getClientIP(request)
    if (!(await checkRateLimitD1(env, `proof:${ip}`, 10, 60 * 60 * 1000))) {
      return Response.json({ error: 'Too many uploads — try again later' }, { status: 429 })
    }

    const form = await request.formData()
    const file = form.get('file')
    if (!(file instanceof File)) {
      return Response.json({ error: 'No file provided' }, { status: 400 })
    }
    if (!ALLOWED.has(file.type)) {
      return Response.json({ error: 'Only PNG, JPG, WEBP or GIF images allowed' }, { status: 400 })
    }
    if (file.size > MAX_SIZE) {
      return Response.json({ error: 'File too large (max 5 MB)' }, { status: 400 })
    }

    const bytes = new Uint8Array(await file.arrayBuffer())
    if (!matchesMagic(file.type, bytes)) {
      return Response.json({ error: 'File content is not a valid image' }, { status: 400 })
    }

    const key = `proofs/${crypto.randomUUID()}.${EXT[file.type]}`
    await env.PROOFS.put(key, bytes.buffer as ArrayBuffer, {
      httpMetadata: { contentType: file.type },
    })
    return Response.json({ success: true, key })
  } catch (error) {
    console.error('Proof upload error:', error)
    return Response.json({ error: 'Upload failed' }, { status: 500 })
  }
}

// GET /api/proof/:key — serve a stored receipt (unguessable key = capability URL)
export async function onRequestGet({ params, env }: { params: { key: string }; env: Env }) {
  const key = params.key || ''
  if (!key.startsWith('proofs/') || key.includes('..')) {
    return new Response('Not found', { status: 404 })
  }
  const obj = await env.PROOFS.get(key)
  if (!obj) return new Response('Not found', { status: 404 })
  return new Response(obj.body, {
    headers: {
      'content-type': obj.httpMetadata?.contentType || 'application/octet-stream',
      'cache-control': 'private, max-age=3600',
    },
  })
}
