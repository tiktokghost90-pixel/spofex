// Phase-1 production-audit fix tests:
//  - security headers on every worker response
//  - legacy /api/order + /api/admin removal (404)
//  - /setupdate retired (no manifest write, staged-release pointer)
//  - proof upload: MIME + magic bytes + 5MB + D1 rate limit
//  - strict coupon validation
//  - stock system removal
//
// Run: node --import ./test/setup.mjs --test test/phase1-fixes.test.ts
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import worker from '../src/worker'
import { onRequestPost as proofPost } from '../functions/api/proof'
import { onRequestPost as ordersPost } from '../functions/api/orders'
import { onRequestPost as interactionsPost } from '../functions/api/discord/interactions'
import { handleAdminApi } from '../functions/api/admin-data'
import { onRequestGet as publicProducts } from '../functions/api/products'

// ---------- Shared in-memory D1 stub ----------

type Row = Record<string, any>
const db = {
  settings: [] as Row[],
  products: [] as Row[],
  plans: [] as Row[],
  codes: [] as Row[],
  orders: [] as Row[],
  order_items: [] as Row[],
  coupons: [] as Row[],
  rate_limits: [] as Row[],
  oauth_states: [] as Row[],
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
const ADMIN = 'test-admin-token'

function queryAll(sql: string, args: any[]): { results: Row[] } {
  const s = norm(sql)
  if (s.startsWith('SELECT * FROM products')) {
    let rows = [...db.products]
    if (s.includes('WHERE visible = 1')) rows = rows.filter(p => p.visible === 1)
    rows.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    return { results: rows }
  }
  if (s.startsWith('SELECT * FROM plans')) {
    let rows = db.plans.filter(p => String(p.product_id) === String(args[0]))
    if (s.includes('visible = 1')) rows = rows.filter(p => p.visible === 1)
    return { results: rows }
  }
  if (s.startsWith('SELECT key, value FROM settings')) {
    if (s.includes('WHERE key IN')) {
      const keys = new Set(args.map(String))
      return { results: db.settings.filter(r => keys.has(r.key)).map(r => ({ key: r.key, value: r.value })) }
    }
    return { results: db.settings.map(r => ({ key: r.key, value: r.value })) }
  }
  if (s.startsWith('SELECT * FROM coupons')) return { results: [...db.coupons] }
  throw new Error(`unstubbed all(): ${s.slice(0, 100)}`)
}

function queryFirst(sql: string, args: any[]): Row | null {
  const s = norm(sql)
  if (s === 'SELECT value FROM settings WHERE key = ?') {
    const r = db.settings.find(x => x.key === args[0])
    return r ? { value: r.value } : null
  }
  if (s.startsWith('SELECT key, value FROM settings WHERE key = ?')) {
    const r = db.settings.find(x => x.key === args[0])
    return r ? { key: r.key, value: r.value } : null
  }
  if (s.includes('FROM plans p JOIN products prod')) {
    const plan = db.plans.find(p => p.id === args[0])
    const prod = plan && db.products.find(x => x.id === plan.product_id)
    return plan && prod ? { ...plan, product_name: prod.name } : null
  }
  if (s.startsWith('SELECT * FROM coupons WHERE code = ?')) {
    return db.coupons.find(c => c.code === args[0] && c.active === 1) || null
  }
  if (s.startsWith('SELECT count FROM rate_limits')) {
    const r = db.rate_limits.find(x => x.bucket === args[0] && x.window_start === args[1])
    return r ? { count: r.count } : null
  }
  if (s.startsWith('SELECT rowid FROM orders')) {
    const o = db.orders.find(x => x.id === args[0])
    return o ? { rowid: o.rowid || 1 } : null
  }
  throw new Error(`unstubbed first(): ${s.slice(0, 100)}`)
}

function applyRun(sql: string, args: any[]) {
  const s = norm(sql)
  if (s.startsWith('UPDATE rate_limits SET count = count + 1')) {
    const r = db.rate_limits.find(x => x.bucket === args[0] && x.window_start === args[1] && x.count < args[2])
    if (r) { r.count++; return { meta: { changes: 1 } } }
    return { meta: { changes: 0 } }
  }
  if (s.startsWith('INSERT OR REPLACE INTO rate_limits')) {
    const i = db.rate_limits.findIndex(x => x.bucket === args[0])
    const row = { bucket: args[0], window_start: args[1], count: 1 }
    if (i >= 0) db.rate_limits[i] = row; else db.rate_limits.push(row)
    return { meta: { changes: 1 } }
  }
  if (s.startsWith('INSERT INTO orders')) {
    db.orders.push({ id: args[0], status: 'pending', rowid: db.orders.length + 1, ...Object.fromEntries([]) })
    return { meta: { changes: 1 } }
  }
  if (s.startsWith('UPDATE orders SET short_id')) return { meta: { changes: 1 } }
  if (s.startsWith('INSERT INTO order_items')) {
    db.order_items.push({ order_id: args[0], product_id: args[1], plan_id: args[2] })
    return { meta: { changes: 1 } }
  }
  if (s.startsWith('INSERT INTO oauth_states') || s.startsWith('UPDATE oauth_states')) return { meta: { changes: 1 } }
  throw new Error(`unstubbed run(): ${s.slice(0, 100)}`)
}

const makeStatement = (sql: string, args: any[]) => ({
  all: async () => queryAll(sql, args),
  first: async () => queryFirst(sql, args),
  run: async () => applyRun(sql, args),
})

const env: any = {
  ADMIN_TOKEN: ADMIN,
  DISCORD_BOT_TOKEN: 'test-bot-token',
  DB: {
    prepare: (sql: string) => ({
      ...makeStatement(sql, []),
      bind: (...args: any[]) => makeStatement(sql, args),
    }),
    batch: async (stmts: any[]) => {
      for (const st of stmts) await st.run()
      return []
    },
  },
  PROOFS: { put: async (key: string) => ({ key }), get: async () => null },
  ASSETS: { fetch: async () => new Response('<html>spa</html>', { headers: { 'content-type': 'text/html' } }) },
}

const discordPosts: { url: string; body: any }[] = []
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input)
  if (url.startsWith('https://api.test/')) {
    backendCalls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null })
    return { ok: true, status: 201, json: async () => ({ ok: true, release: { kind: 'launcher', version: '9.9.9', signed: true } }), text: async () => '{}' }
  }
  if (url.startsWith('https://discord.com/')) {
    discordPosts.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null })
    return { ok: true, status: 200, json: async () => ({ id: 'm1', roles: ['ROLE_ADMIN'] }), text: async () => '{}' }
  }
  throw new Error(`unexpected fetch: ${url}`)
}) as any

beforeEach(() => {
  for (const k of Object.keys(db) as (keyof typeof db)[]) db[k] = []
  discordPosts.length = 0
})

// ---------- 1. Security headers ----------

test('worker adds security headers to asset and API responses', async () => {
  const assetRes = await worker.fetch(new Request('https://spofex.shop/'), env, {} as any)
  assert.equal(assetRes.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains')
  assert.equal(assetRes.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(assetRes.headers.get('x-frame-options'), 'DENY')
  assert.equal(assetRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin')
  const csp = assetRes.headers.get('content-security-policy') || ''
  assert.ok(csp.includes("default-src 'self'") && csp.includes("frame-ancestors 'none'"))

  const apiRes = await worker.fetch(new Request('https://spofex.shop/api/definitely-not-a-route'), env, {} as any)
  assert.equal(apiRes.status, 404)
  assert.equal(apiRes.headers.get('x-content-type-options'), 'nosniff')
})

// ---------- 2. Legacy routes removed ----------

test('legacy /api/order is gone', async () => {
  const res = await worker.fetch(new Request('https://spofex.shop/api/order'), env, {} as any)
  assert.equal(res.status, 404)
  const res2 = await worker.fetch(new Request('https://spofex.shop/api/order', { method: 'POST' }), env, {} as any)
  assert.equal(res2.status, 404)
})

// ---------- 3. /setupdate publishes launcher release via backend ----------

const bytesToHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')

const seedDiscordSettings = () => {
  db.settings.push({ key: 'discord_admin_role_id', value: 'ROLE_ADMIN' })
}

const backendCalls: { url: string; body: any }[] = []

test('/setupdate publishes launcher release to backend, no legacy manifest', async () => {
  seedDiscordSettings()
  env.API_BASE = 'https://api.test'
  env.BOT_API_KEY = 'bot-key'
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as any
  const pubHex = bytesToHex(await crypto.subtle.exportKey('raw', publicKey))
  env.DISCORD_PUBLIC_KEY = pubHex
  env.DISCORD_APPLICATION_ID = 'APP1'

  const interaction = {
    type: 2,
    token: 'tok1',
    guild_id: 'G1',
    channel_id: 'C1',
    member: { user: { id: 'U1', username: 'admin' }, roles: ['ROLE_ADMIN'] },
    data: { name: 'setupdate', options: [
      { name: 'version', value: '9.9.9' },
      { name: 'filename', value: 'SpoFex.exe' },
      { name: 'url', value: 'https://example.com/x.exe' },
      { name: 'sha256', value: 'a'.repeat(64) },
      { name: 'notes', value: 'test release' },
      { name: 'required', value: true },
    ] },
  }
  const raw = JSON.stringify(interaction)
  const ts = String(Date.now())
  const sigBuf = await crypto.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(ts + raw))
  const sig = bytesToHex(sigBuf)

  const res = await interactionsPost({
    request: new Request('https://spofex.shop/api/discord/interactions', {
      method: 'POST',
      headers: { 'x-signature-ed25519': sig, 'x-signature-timestamp': ts, 'content-type': 'application/json' },
      body: raw,
    }),
    env, ctx: { waitUntil: (p: Promise<any>) => p } as any,
  })
  assert.equal(res.status, 200)
  await new Promise(r => setTimeout(r, 80))

  // Backend publish endpoint called once with the typed values
  assert.equal(backendCalls.length, 1)
  assert.equal(backendCalls[0].url, 'https://api.test/api/v1/bot/releases/publish')
  assert.deepEqual(backendCalls[0].body, {
    version: '9.9.9', url: 'https://example.com/x.exe',
    sha256: 'a'.repeat(64), notes: 'test release',
    filename: 'SpoFex.exe', mandatory: true,
  })
  // No legacy manifest write, no Discord release card
  assert.equal(db.settings.find(s => s.key === 'launcher_release'), undefined)
  const releaseCard = discordPosts.find(p => p.url.includes('/channels/') && p.url.includes('/messages')
    && JSON.stringify(p.body || {}).includes('NEW RELEASE'))
  assert.equal(releaseCard, undefined)
  // Ephemeral followup confirms publish
  const followup = discordPosts.find(p => p.url.includes('/webhooks/'))
  assert.ok(followup, 'expected an ephemeral followup edit')
  assert.ok(JSON.stringify(followup.body).includes('published'))
})

test('/setupdate rejects invalid input before calling backend', async () => {
  seedDiscordSettings()
  env.API_BASE = 'https://api.test'
  env.BOT_API_KEY = 'bot-key'
  backendCalls.length = 0
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as any
  env.DISCORD_PUBLIC_KEY = bytesToHex(await crypto.subtle.exportKey('raw', publicKey))
  env.DISCORD_APPLICATION_ID = 'APP1'

  const mk = async (options: any[]) => {
    const interaction = {
      type: 2, token: 'tok2', guild_id: 'G1', channel_id: 'C1',
      member: { user: { id: 'U1', username: 'admin' }, roles: ['ROLE_ADMIN'] },
      data: { name: 'setupdate', options },
    }
    const raw = JSON.stringify(interaction)
    const ts = String(Date.now())
    const sig = bytesToHex(await crypto.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(ts + raw)))
    return interactionsPost({
      request: new Request('https://spofex.shop/api/discord/interactions', {
        method: 'POST',
        headers: { 'x-signature-ed25519': sig, 'x-signature-timestamp': ts, 'content-type': 'application/json' },
        body: raw,
      }),
      env, ctx: { waitUntil: (p: Promise<any>) => p } as any,
    })
  }

  // bad sha256
  await mk([
    { name: 'version', value: '1.0.0' }, { name: 'url', value: 'https://x.com/a.exe' },
    { name: 'sha256', value: 'xyz' }, { name: 'notes', value: 'n' },
  ])
  await new Promise(r => setTimeout(r, 50))
  assert.equal(backendCalls.length, 0)

  // missing notes
  await mk([
    { name: 'version', value: '1.0.0' }, { name: 'url', value: 'https://x.com/a.exe' },
    { name: 'sha256', value: 'a'.repeat(64) },
  ])
  await new Promise(r => setTimeout(r, 50))
  assert.equal(backendCalls.length, 0)
})

// ---------- 4. Proof upload hardening ----------

const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const upload = (file: File) => {
  const form = new FormData()
  form.append('file', file)
  return proofPost({ request: new Request('https://spofex.shop/api/proof', { method: 'POST', body: form }), env } as any)
}

test('proof upload accepts a real PNG', async () => {
  const res = await upload(new File([pngBytes], 'r.png', { type: 'image/png' }))
  const body = await res.json() as any
  assert.equal(res.status, 200)
  assert.ok(body.key?.startsWith('proofs/'))
})

test('proof upload rejects fake image content (MIME lies)', async () => {
  const fake = new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c, 0x3e, 0x3c, 0x2f, 0x68, 0x74, 0x6d, 0x6c, 0x3e])
  const res = await upload(new File([fake], 'x.png', { type: 'image/png' }))
  assert.equal(res.status, 400)
})

test('proof upload rejects disallowed MIME and oversize files', async () => {
  const exe = new File([new Uint8Array([0x4d, 0x5a, 1, 2])], 'x.exe', { type: 'application/x-msdownload' })
  assert.equal((await upload(exe)).status, 400)
  const bigPng = new Uint8Array(5 * 1024 * 1024 + 1)
  bigPng.set(pngBytes)
  const res = await upload(new File([bigPng], 'big.png', { type: 'image/png' }))
  assert.equal(res.status, 400)
})

test('proof upload is rate limited per IP via D1 counter', async () => {
  // 10 allowed per hour
  for (let i = 0; i < 10; i++) {
    const res = await upload(new File([pngBytes], `r${i}.png`, { type: 'image/png' }))
    assert.equal(res.status, 200, `upload ${i + 1} should pass`)
  }
  const res = await upload(new File([pngBytes], 'r11.png', { type: 'image/png' }))
  assert.equal(res.status, 429)
  assert.equal(db.rate_limits.length, 1, 'one rate_limits row per bucket/window')
})

// ---------- 5. Strict coupon validation ----------

const seedPlan = () => {
  db.products.push({ id: 'p1', name: 'Prod', visible: 1, sort_order: 1 })
  db.plans.push({ id: 1, product_id: 'p1', label: 'Monthly', duration_value: 30, price_cents: 1000, visible: 1 })
}

const orderBody = (extra: any = {}) => new Request('https://spofex.shop/api/orders', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'cf-connecting-ip': '1.2.3.4' },
  body: JSON.stringify({
    items: [{ product_id: 'p1', plan_id: 1, quantity: 1 }],
    discord: 'buyer', payment_method: 'binance', ...extra,
  }),
})

test('invalid coupon code is rejected, not silently ignored', async () => {
  seedPlan()
  db.coupons.push({ code: 'GOOD10', discount_percent: 10, active: 1 })
  const res = await ordersPost({ request: orderBody({ coupon_code: 'NOPE' }), env } as any)
  assert.equal(res.status, 400)
  const body = await res.json() as any
  assert.match(body.error, /coupon/i)
  assert.equal(db.orders.length, 0, 'no order may be created')
})

test('inactive coupon is rejected', async () => {
  seedPlan()
  db.coupons.push({ code: 'OLD20', discount_percent: 20, active: 0 })
  const res = await ordersPost({ request: orderBody({ coupon_code: 'old20' }), env } as any)
  assert.equal(res.status, 400)
})

test('valid coupon applies server-side discount and order is created', async () => {
  seedPlan()
  db.coupons.push({ code: 'GOOD10', discount_percent: 10, active: 1 })
  const res = await ordersPost({ request: orderBody({ coupon_code: 'good10' }), env } as any)
  assert.equal(res.status, 200)
  const body = await res.json() as any
  assert.equal(body.amount, 9) // $10.00 - 10% = $9.00
  assert.equal(db.orders.length, 1)
  assert.equal(db.order_items.length, 1)
})

// ---------- 6. Stock system removed ----------

test('public products no longer expose stock counters', async () => {
  db.products.push({ id: 'p1', name: 'Prod', visible: 1, sort_order: 1 })
  db.plans.push({ id: 1, product_id: 'p1', label: 'M', duration_value: 30, price_cents: 100, visible: 1 })
  const res = await publicProducts({ request: new Request('https://x/api/products'), env } as any)
  const body = await res.json() as any
  assert.equal(body.products[0].plans[0].stock, undefined)
})

test('admin products no longer expose stock; stock action is gone', async () => {
  db.products.push({ id: 'p1', name: 'Prod', visible: 1, sort_order: 1 })
  db.plans.push({ id: 1, product_id: 'p1', label: 'M', duration_value: 30, price_cents: 100, visible: 1 })
  const res = await handleAdminApi(new Request('https://x/api/admin/products', {
    headers: { authorization: `Bearer ${ADMIN}` },
  }), env, 'products')
  const body = await res.json() as any
  assert.equal(body.products[0].plans[0].stock, undefined)

  const stockRes = await handleAdminApi(new Request('https://x/api/admin/stock', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN}` },
    body: JSON.stringify({ plan_id: 1, stock: 5 }),
  }), env, 'stock')
  assert.ok(stockRes.status === 400 || stockRes.status === 404, 'stock endpoint must be gone')
  const stockBody = await stockRes.json() as any
  assert.ok(!stockBody.success)
})
