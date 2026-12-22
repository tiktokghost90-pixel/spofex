import type { Env } from '../types/env'

const MAX_SIZE = 5 * 1024 * 1024 // 5 MB
const ALLOWED = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

// POST /api/proof — upload a payment receipt image to R2, returns { key }
export async function onRequestPost({ request, env }: { request: Request; env: Env }) {
  try {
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

    const key = `proofs/${crypto.randomUUID()}.${EXT[file.type]}`
    await env.PROOFS.put(key, await file.arrayBuffer(), {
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
