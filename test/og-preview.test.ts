// OG link-preview tests — dynamic meta injection, admin image upload
// validation, public /api/og-image endpoint, and worker HTML pipeline.
//
// Run: node --import ./test/setup.mjs --test test/og-preview.test.ts
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { injectOgMeta, buildOgBlock, OG_R2_KEY, onRequestGet as ogImageGet } from '../functions/api/og-meta'
import { handleAdminApi } from '../functions/api/admin-data'
import worker from '../src/worker'

const TOKEN = 'test-admin-token'
const ORIGIN = 'https://spofex.shop'

const HTML = `<!doctype html><html><head>
<title>Old Title</title>
<!--SPOFEX_OG-->
    <meta property="og:title" content="DEFAULT_TITLE" />
    <meta property="og:image" content="DEFAULT_IMG" />
<!--/SPOFEX_OG-->
</head><body></body></html>`

// ---------- stubs ----------
const settingsRows: Record<string, string> = {}
const r2Store = new Map<string, { body: Uint8Array; contentType: string }>()
let failDb = false

const env: any = {
  ADMIN_TOKEN: TOKEN,
  DB: {
    prepare: (sql: string) => {
      const s = sql.replace(/\s+/g, ' ').trim()
      const make = (bound: any[]) => {
        const stmt: any = {
          bind: (...more: any[]) => make([...bound, ...more]),
          all: async () => {
            if (failDb) throw new Error('D1 down')
            if (s.startsWith('SELECT key, value FROM settings WHERE key IN')) {
              // injectOgMeta uses inline key literals (no .bind()); admin
              // settings GET binds keys. Handle both: bound args when present,
              // otherwise return every settings row (caller filters by key).
              const keys = bound.length ? new Set(bound.map(String)) : null
              return {
                results: Object.entries(settingsRows)
                  .filter(([k]) => !keys || keys.has(k))
                  .map(([key, value]) => ({ key, value })),
              }
            }
            return { results: [] }
          },
          first: async () => null,
          run: async () => {
            if (s.startsWith('INSERT OR REPLACE INTO settings')) {
              settingsRows[String(bound[0])] = String(bound[1])
            }
            return { meta: {} }
          },
        }
        return stmt
      }
      return make([])
    },
  },
  PROOFS: {
    get: async (key: string) => {
      const o = r2Store.get(key)
      if (!o) return null
      return { body: o.body, httpMetadata: { contentType: o.contentType } }
    },
    put: async (key: string, body: any, opts?: any) => {
      const bytes = body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer())
      r2Store.set(key, { body: bytes, contentType: opts?.httpMetadata?.contentType || 'application/octet-stream' })
      return {}
    },
    delete: async (key: string) => { r2Store.delete(key) },
  },
  ASSETS: {
    fetch: async () => new Response(HTML, { headers: { 'content-type': 'text/html' } }),
  },
}

const PNG_B64 = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(64).fill(1)]).toString('base64')
const JPEG_B64 = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...new Array(64).fill(2)]).toString('base64')

const adminReq = (payload: any) => new Request('https://spofex.shop/api/admin/og_image', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
  body: JSON.stringify(payload),
})

beforeEach(() => {
  for (const k of Object.keys(settingsRows)) delete settingsRows[k]
  r2Store.clear()
  failDb = false
})

// ---------- injectOgMeta ----------

test('no markers → HTML returned untouched', async () => {
  const html = '<html><head><title>x</title></head></html>'
  assert.equal(await injectOgMeta(html, env, ORIGIN), html)
})

test('nothing configured → byte-identical (defaults already in HTML)', async () => {
  assert.equal(await injectOgMeta(HTML, env, ORIGIN), HTML)
})

test('custom title/description replace OG + twitter tags and <title>', async () => {
  settingsRows.og_title = 'My Custom <Store>'
  settingsRows.og_description = 'Line one\nLine two'
  const out = await injectOgMeta(HTML, env, ORIGIN)
  assert.match(out, /og:title" content="My Custom &lt;Store&gt;"/)
  assert.match(out, /og:description" content="Line one Line two"/)
  assert.match(out, /twitter:title" content="My Custom &lt;Store&gt;"/)
  assert.match(out, /<title>My Custom &lt;Store&gt;<\/title>/)
  assert.match(out, /og:image" content="https:\/\/spofex\.shop\/og-banner\.png"/)
})

test('custom image flag → og:image points at /api/og-image, dims omitted', async () => {
  settingsRows.og_image = '1'
  const out = await injectOgMeta(HTML, env, ORIGIN)
  assert.match(out, /og:image" content="https:\/\/spofex\.shop\/api\/og-image"/)
  assert.match(out, /twitter:image" content="https:\/\/spofex\.shop\/api\/og-image"/)
  assert.ok(!out.includes('og:image:width'))
})

test('HTML-escaping prevents markup injection via settings', async () => {
  settingsRows.og_title = '"><script>alert(1)</script>'
  const out = await injectOgMeta(HTML, env, ORIGIN)
  assert.ok(!out.includes('<script>alert'))
  assert.match(out, /&lt;script&gt;/)
})

test('DB failure → serves default HTML instead of breaking', async () => {
  failDb = true
  settingsRows.og_title = 'X'
  assert.equal(await injectOgMeta(HTML, env, ORIGIN), HTML)
})

test('buildOgBlock emits absolute URLs and escapes values', () => {
  const block = buildOgBlock({ title: 'T"<', description: 'D&', imageUrl: 'https://x/i.png', imageWidth: 1200, imageHeight: 630 })
  assert.match(block, /og:image:width" content="1200"/)
  assert.match(block, /og:title" content="T&quot;&lt;"/)
})

// ---------- admin og_image action ----------

test('upload valid PNG → stored in R2, flag set, returns URL', async () => {
  const res = await handleAdminApi(adminReq({ image: PNG_B64 }), env, 'og_image')
  assert.equal(res.status, 200)
  const body: any = await res.json()
  assert.equal(body.success, true)
  assert.equal(body.og_image_url, '/api/og-image')
  assert.equal(settingsRows.og_image, '1')
  assert.ok(r2Store.has(OG_R2_KEY))
  assert.equal(r2Store.get(OG_R2_KEY)!.contentType, 'image/png')
})

test('upload JPEG accepted with correct content type', async () => {
  const res = await handleAdminApi(adminReq({ image: JPEG_B64 }), env, 'og_image')
  assert.equal(res.status, 200)
  assert.equal(r2Store.get(OG_R2_KEY)!.contentType, 'image/jpeg')
})

test('declared PNG but actual bytes are not → rejected', async () => {
  const fake = 'data:image/png;base64,' + Buffer.from('not an image at all, just text bytes here........').toString('base64')
  const res = await handleAdminApi(adminReq({ image: fake }), env, 'og_image')
  assert.equal(res.status, 400)
  assert.equal(r2Store.size, 0)
})

test('non-image data URL → rejected', async () => {
  const res = await handleAdminApi(adminReq({ image: 'data:text/html;base64,PGI+' }), env, 'og_image')
  assert.equal(res.status, 400)
})

test('oversized data URL → rejected before decode', async () => {
  const big = 'data:image/png;base64,' + 'A'.repeat(7_100_000)
  const res = await handleAdminApi(adminReq({ image: big }), env, 'og_image')
  assert.equal(res.status, 400)
})

test('remove → R2 object deleted, flag cleared', async () => {
  r2Store.set(OG_R2_KEY, { body: new Uint8Array([1]), contentType: 'image/png' })
  settingsRows.og_image = '1'
  const res = await handleAdminApi(adminReq({ image: null }), env, 'og_image')
  assert.equal(res.status, 200)
  assert.equal(r2Store.size, 0)
  assert.equal(settingsRows.og_image, '0')
})

test('og_image requires admin token', async () => {
  const res = await handleAdminApi(new Request('https://x/api/admin/og_image', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  }), env, 'og_image')
  assert.equal(res.status, 401)
})

// ---------- /api/og-image ----------

test('og-image serves R2 object with stored content type', async () => {
  r2Store.set(OG_R2_KEY, { body: new Uint8Array([137, 80, 78, 71]), contentType: 'image/png' })
  const res = await ogImageGet({ env } as any)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'image/png')
  assert.match(res.headers.get('cache-control') || '', /max-age=3600/)
})

test('og-image 404 when nothing uploaded', async () => {
  const res = await ogImageGet({ env } as any)
  assert.equal(res.status, 404)
})

// ---------- worker HTML pipeline ----------

test('worker injects custom OG meta into HTML responses', async () => {
  settingsRows.og_title = 'Injected Title'
  settingsRows.og_description = 'Injected desc'
  const res = await worker.fetch(new Request('https://spofex.shop/'), env, {} as any)
  const html = await res.text()
  assert.match(html, /og:title" content="Injected Title"/)
  assert.match(html, /og:description" content="Injected desc"/)
  // security headers still applied
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  // HTML must not be edge-cached — OG meta is dynamic
  assert.equal(res.headers.get('cloudflare-cdn-cache-control'), 'no-store')
})

test('worker leaves HTML untouched when nothing configured', async () => {
  const res = await worker.fetch(new Request('https://spofex.shop/'), env, {} as any)
  assert.equal(await res.text(), HTML)
})

test('worker routes /api/og-image', async () => {
  r2Store.set(OG_R2_KEY, { body: new Uint8Array([1, 2, 3]), contentType: 'image/webp' })
  const res = await worker.fetch(new Request('https://spofex.shop/api/og-image'), env, {} as any)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'image/webp')
})
