// Product deletion tests — runs the REAL admin-data + public products
// handlers against an in-memory D1 stub.
//
// Covers: hard delete (no references), soft delete/archive (has orders or
// grants), D1 persistence across repeated reads, public storefront
// exclusion, restore, historical-record preservation, DB-failure honesty,
// and the admin product mapper keeping visible/sort_order.
//
// Run: node --import ./test/setup.mjs --test test/product-delete.test.ts
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { handleAdminApi } from '../functions/api/admin-data'
import { onRequestGet as publicProducts } from '../functions/api/products'
import { mapAdminProduct } from '../src/data/store'

const TOKEN = 'test-admin-token'

// ---------- In-memory D1 stub ----------

type Row = Record<string, any>
const db = {
  products: [] as Row[],
  plans: [] as Row[],
  codes: [] as Row[],
  orders: [] as Row[],
  grants: [] as Row[],
  order_items: [] as Row[],
  settings: [] as Row[],
}
let failProductDelete = false

const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
const byId = (rows: Row[], id: any) => rows.find(r => String(r.id) === String(id))

function queryAll(sql: string, args: any[]): { results: Row[] } {
  const s = norm(sql)
  if (s.startsWith('SELECT * FROM products')) {
    let rows = [...db.products]
    if (s.includes('WHERE visible = 1')) rows = rows.filter(p => p.visible === 1 || p.visible === true)
    if (s.includes('WHERE id = ?')) rows = rows.filter(p => String(p.id) === String(args[0]))
    rows.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || (a.created_at ?? 0) - (b.created_at ?? 0))
    return { results: rows }
  }
  if (s.startsWith('SELECT * FROM plans')) {
    let rows = db.plans.filter(p => String(p.product_id) === String(args[0]))
    if (s.includes('visible = 1')) rows = rows.filter(p => p.visible === 1 || p.visible === true)
    rows.sort((a, b) => (a.duration_value ?? 0) - (b.duration_value ?? 0))
    return { results: rows }
  }
  if (s.startsWith('SELECT key, value FROM settings WHERE key IN')) {
    const keys = new Set(args.map(String))
    return { results: db.settings.filter(r => keys.has(r.key)).map(r => ({ key: r.key, value: r.value })) }
  }
  throw new Error(`unstubbed all() query: ${s.slice(0, 120)}`)
}

function queryFirst(sql: string, args: any[]): Row | null {
  const s = norm(sql)
  if (s === 'SELECT value FROM settings WHERE key = ?') {
    const r = db.settings.find(x => x.key === args[0])
    return r ? { value: r.value } : null
  }
  if (s.startsWith('SELECT * FROM products WHERE id = ?')) {
    const p = db.products.find(x => String(x.id) === String(args[0]) && (x.visible === 1 || x.visible === true))
    return p || null
  }
  if (s.includes('FROM codes') && s.includes('COUNT')) {
    const count = db.codes.filter(c => String(c.plan_id) === String(args[0]) && c.status === 'available').length
    return { count }
  }
  if (s.includes('FROM orders WHERE product_id = ?') && s.includes('AS c')) {
    const c =
      db.orders.filter(o => String(o.product_id) === String(args[0])).length +
      db.grants.filter(g => String(g.product_id) === String(args[1])).length +
      db.order_items.filter(i => String(i.product_id) === String(args[2])).length
    return { c }
  }
  throw new Error(`unstubbed first() query: ${s.slice(0, 120)}`)
}

function applyRun(sql: string, args: any[]) {
  const s = norm(sql)
  if (s === 'DELETE FROM codes WHERE product_id = ?') {
    db.codes = db.codes.filter(c => String(c.product_id) !== String(args[0]))
    return { meta: { changes: 1 } }
  }
  if (s === 'DELETE FROM plans WHERE product_id = ?') {
    db.plans = db.plans.filter(p => String(p.product_id) !== String(args[0]))
    return { meta: { changes: 1 } }
  }
  if (s === 'DELETE FROM products WHERE id = ?') {
    if (failProductDelete) throw new Error('D1 write failed')
    db.products = db.products.filter(p => String(p.id) !== String(args[0]))
    return { meta: { changes: 1 } }
  }
  if (s.startsWith('UPDATE products SET visible = 0')) {
    const p = byId(db.products, args[0]); if (p) p.visible = 0
    return { meta: { changes: p ? 1 : 0 } }
  }
  if (s.startsWith('UPDATE products SET visible = 1')) {
    const p = byId(db.products, args[0]); if (p) p.visible = 1
    return { meta: { changes: p ? 1 : 0 } }
  }
  if (s.startsWith('UPDATE plans SET visible = 0')) {
    for (const p of db.plans.filter(x => String(x.product_id) === String(args[0]))) p.visible = 0
    return { meta: { changes: 1 } }
  }
  if (s.startsWith('UPDATE plans SET visible = 1')) {
    for (const p of db.plans.filter(x => String(x.product_id) === String(args[0]))) p.visible = 1
    return { meta: { changes: 1 } }
  }
  throw new Error(`unstubbed run() query: ${s.slice(0, 120)}`)
}

const makeStatement = (sql: string, args: any[]) => ({
  all: async () => queryAll(sql, args),
  first: async () => queryFirst(sql, args),
  run: async () => applyRun(sql, args),
})

const env: any = {
  ADMIN_TOKEN: TOKEN,
  DB: {
    prepare: (sql: string) => ({
      ...makeStatement(sql, []),
      bind: (...args: any[]) => makeStatement(sql, args),
    }),
  },
}

// postAudit early-returns without a configured channel — no Discord fetch needed.
globalThis.fetch = (async () => { throw new Error('unexpected fetch') }) as any

const adminReq = (payload: any) => new Request('https://spofex.shop/api/admin/products', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
  body: JSON.stringify(payload),
})
const publicReq = (qs = '') => new Request(`https://spofex.shop/api/products${qs}`)

const seedProduct = (id: string, visible = 1) => {
  db.products.push({ id, name: `Product ${id}`, description: '', image_url: '', visible, sort_order: 1, created_at: 1, license_product: null })
  db.plans.push({ id: 100, product_id: id, label: 'Monthly', duration_value: 30, duration_unit: 'days', price_cents: 1000, visible: 1 })
  db.codes.push({ id: 1, product_id: id, plan_id: 100, code: 'CODE-1', status: 'available' })
}

beforeEach(() => {
  for (const k of Object.keys(db) as (keyof typeof db)[]) db[k] = []
  failProductDelete = false
})

// ---------- Tests ----------

test('delete with no references hard-deletes product, plans and codes', async () => {
  seedProduct('clean')
  const res = await handleAdminApi(adminReq({ action: 'delete', id: 'clean' }), env, 'products')
  const body = await res.json() as any
  assert.equal(res.status, 200)
  assert.equal(body.deleted, true)
  assert.equal(db.products.length, 0)
  assert.equal(db.plans.length, 0)
  assert.equal(db.codes.length, 0)

  const admin = await (await handleAdminApi(new Request('https://x/api/admin/products', {
    headers: { authorization: `Bearer ${TOKEN}` },
  }), env, 'products')).json() as any
  assert.equal(admin.products.length, 0)

  const pub = await (await publicProducts({ request: publicReq(), env } as any)).json() as any
  assert.equal(pub.products.length, 0)
})

test('delete with order history soft-deletes: row kept, visible=0, history untouched', async () => {
  seedProduct('legacy')
  db.orders.push({ id: 'o1', product_id: 'legacy', plan_id: 100, status: 'paid' })
  db.grants.push({ id: 7, member_id: '123', product_id: 'legacy', plan_id: 100 })
  db.order_items.push({ id: 3, order_id: 'o1', product_id: 'legacy', plan_id: 100 })

  const res = await handleAdminApi(adminReq({ action: 'delete', id: 'legacy' }), env, 'products')
  const body = await res.json() as any
  assert.equal(body.hidden, true)
  assert.equal(db.products.length, 1, 'product row must be preserved')
  assert.equal(db.products[0].visible, 0)
  assert.equal(db.plans[0].visible, 0)
  // Historical records untouched
  assert.equal(db.orders.length, 1)
  assert.equal(db.grants.length, 1)
  assert.equal(db.order_items.length, 1)
  assert.equal(db.codes.length, 1, 'codes preserved for audit trail')
})

test('hidden product stays hidden across repeated admin + public reads (refresh-safe)', async () => {
  seedProduct('legacy')
  db.orders.push({ id: 'o1', product_id: 'legacy', plan_id: 100 })
  await handleAdminApi(adminReq({ action: 'delete', id: 'legacy' }), env, 'products')

  for (let i = 0; i < 2; i++) {
    const admin = await (await handleAdminApi(new Request('https://x/api/admin/products', {
      headers: { authorization: `Bearer ${TOKEN}` },
    }), env, 'products')).json() as any
    const p = admin.products.find((x: any) => x.id === 'legacy')
    assert.ok(p, 'admin list still shows archived product')
    assert.equal(p.visible, 0, 'admin mapping must expose visible=0')

    const pub = await (await publicProducts({ request: publicReq(), env } as any)).json() as any
    assert.equal(pub.products.find((x: any) => x.id === 'legacy'), undefined, 'storefront must exclude hidden product')
  }
})

test('hidden product returns 404 on public single-product endpoint', async () => {
  seedProduct('legacy')
  db.orders.push({ id: 'o1', product_id: 'legacy', plan_id: 100 })
  await handleAdminApi(adminReq({ action: 'delete', id: 'legacy' }), env, 'products')
  const res = await publicProducts({ request: publicReq('?product=legacy'), env } as any)
  assert.equal(res.status, 404)
})

test('restore brings product and plans back to the storefront', async () => {
  seedProduct('legacy')
  db.orders.push({ id: 'o1', product_id: 'legacy', plan_id: 100 })
  await handleAdminApi(adminReq({ action: 'delete', id: 'legacy' }), env, 'products')

  const res = await handleAdminApi(adminReq({ action: 'restore', id: 'legacy' }), env, 'products')
  assert.equal((await res.json() as any).success, true)
  assert.equal(db.products[0].visible, 1)
  assert.equal(db.plans[0].visible, 1, 'restore must unhide plans too')

  const pub = await (await publicProducts({ request: publicReq(), env } as any)).json() as any
  const p = pub.products.find((x: any) => x.id === 'legacy')
  assert.ok(p, 'restored product visible on storefront')
  assert.equal(p.plans.length, 1)
})

test('DB failure never reports success and preserves the product', async () => {
  seedProduct('fragile')
  failProductDelete = true
  const res = await handleAdminApi(adminReq({ action: 'delete', id: 'fragile' }), env, 'products')
  assert.equal(res.status, 500)
  const body = await res.json() as any
  assert.ok(!body.success)
  assert.equal(db.products.length, 1, 'product must survive failed delete')
  assert.equal(db.products[0].visible, 1)
})

test('unauthorized delete is rejected', async () => {
  seedProduct('secure')
  const res = await handleAdminApi(new Request('https://x/api/admin/products', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer wrong' },
    body: JSON.stringify({ action: 'delete', id: 'secure' }),
  }), env, 'products')
  assert.equal(res.status, 401)
  assert.equal(db.products.length, 1)
})

test('mapAdminProduct preserves visible and sort_order (regression: hidden badge data)', () => {
  const mapped = mapAdminProduct({
    id: 'p1', name: 'N', about: 'a', image: 'i', license_product: null,
    visible: 0, sort_order: 7,
    plans: [{ id: 1, label: 'L', value: 30, price: 5, stock: 3, visible: 0 }],
  })
  assert.equal(mapped.visible, 0)
  assert.equal(mapped.sort_order, 7)
  assert.equal(mapped.plans[0].visible, 0)
})
