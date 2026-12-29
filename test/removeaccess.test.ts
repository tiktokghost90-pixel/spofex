// /removeaccess revocation tests — runs the REAL worker modules
// (functions/api/license/revoke.ts + functions/api/discord/grants.ts)
// against an in-memory D1 stub and a fake license backend + Discord API.
//
// Run: node --import ./test/setup.mjs --test test/removeaccess.test.ts
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { revokeBackendProductAccess, revokeSelectedBackendSub, listProductBackendSubs } from '../functions/api/license/revoke'
import { endProductAccess } from '../functions/api/discord/grants'

// ---------- In-memory D1 stub ----------
// Only the exact queries used by the revocation path are implemented;
// anything else throws so untested SQL can't silently pass.

type Row = Record<string, any>
const db = {
  settings: [] as Row[],
  products: [] as Row[],
  grants: [] as Row[],
  orders: [] as Row[],
  order_items: [] as Row[],
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim()

function queryAll(sql: string, args: any[]): { results: Row[] } {
  const s = norm(sql)
  if (s.startsWith('SELECT key, value FROM settings WHERE key IN')) {
    const keys = new Set(args.map(String))
    return { results: db.settings.filter(r => keys.has(r.key)).map(r => ({ key: r.key, value: r.value })) }
  }
  if (s === 'SELECT id FROM grants WHERE member_id = ? AND product_id = ? AND revoked = 0') {
    return { results: db.grants.filter(g => g.member_id === args[0] && g.product_id === args[1] && !g.revoked).map(g => ({ id: g.id })) }
  }
  if (s.startsWith('SELECT DISTINCT order_id FROM grants')) {
    const ids = [...new Set(db.grants
      .filter(g => g.member_id === args[0] && g.product_id === args[1] && g.order_id != null)
      .map(g => String(g.order_id)))]
    return { results: ids.map(order_id => ({ order_id })) }
  }
  if (s.includes('FROM order_items oi JOIN orders o')) {
    const memberId = String(args[0])
    const items = db.order_items.filter(i => {
      const o = db.orders.find(x => x.id === i.order_id)
      return o && String(o.discord_member_id) === memberId && o.status === 'paid' && i.fulfillment_status === 'fulfilled'
    })
    return { results: items.map(i => ({ order_id: i.order_id, product_id: i.product_id, product_name: i.product_name })) }
  }
  throw new Error(`unstubbed all() query: ${s.slice(0, 120)}`)
}

function queryFirst(sql: string, args: any[]): Row | null {
  const s = norm(sql)
  if (s === 'SELECT value FROM settings WHERE key = ?') {
    const r = db.settings.find(x => x.key === args[0])
    return r ? { value: r.value } : null
  }
  if (s === 'SELECT license_product FROM products WHERE id = ?') {
    const p = db.products.find(x => String(x.id) === String(args[0]))
    return p ? { license_product: p.license_product ?? null } : null
  }
  if (s.startsWith('SELECT name FROM products WHERE id = ?')) {
    const p = db.products.find(x => String(x.id) === String(args[0]))
    return p ? { id: p.id, name: p.name } : null
  }
  if (s === 'SELECT * FROM grants WHERE id = ?') {
    return db.grants.find(g => g.id === args[0]) || null
  }
  if (s.startsWith('SELECT COUNT(*) as c FROM grants')) {
    const [memberId, roleId, now, excludeId] = args
    const c = db.grants.filter(g =>
      g.member_id === memberId && g.role_id === roleId && !g.revoked && !g.disabled &&
      Number(g.expires_at) > Number(now) && g.id !== excludeId
    ).length
    return { c }
  }
  throw new Error(`unstubbed first() query: ${s.slice(0, 120)}`)
}

function applyRun(sql: string, args: any[]) {
  const s = norm(sql)
  if (s === 'UPDATE grants SET revoked = 1, removed_by = ?, removed_at = unixepoch() WHERE id = ?') {
    const g = db.grants.find(x => x.id === args[1])
    if (g) { g.revoked = 1; g.removed_by = args[0] }
    return { meta: { changes: g ? 1 : 0 } }
  }
  throw new Error(`unstubbed run() query: ${s.slice(0, 120)}`)
}

const prepare = (sql: string) => ({
  bind: (...args: any[]) => ({
    all: async () => queryAll(sql, args),
    first: async () => queryFirst(sql, args),
    run: async () => applyRun(sql, args),
  }),
  // Some callers use .first()/.all() without bind — not used in this path.
})

// ---------- Fake license backend + Discord ----------

const backend = {
  customers: new Map<string, any>(),
  failCustomerGet: false,
  failRevoke: false,
}

const discordCalls: { method: string; url: string }[] = []

const jsonRes = (status: number, obj: any) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => obj,
  text: async () => JSON.stringify(obj),
})

const realFetch = globalThis.fetch
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input)
  if (url.startsWith('https://discord.com/')) {
    discordCalls.push({ method: init?.method || 'GET', url })
    return jsonRes(init?.method === 'DELETE' ? 204 : 200, {})
  }
  if (url.startsWith('http://license.test/api/v1')) {
    if (backend.failCustomerGet && url.includes('/bot/customers/')) {
      return jsonRes(500, { error: 'backend down' })
    }
    const custMatch = url.match(/\/bot\/customers\/([^/]+)$/)
    if (custMatch && (!init?.method || init.method === 'GET')) {
      const c = backend.customers.get(decodeURIComponent(custMatch[1]))
      return c ? jsonRes(200, c) : jsonRes(404, { error: 'No key for this Discord account' })
    }
    const revMatch = url.match(/\/bot\/customers\/([^/]+)\/subscriptions\/([^/]+)\/revoke$/)
    if (revMatch && init?.method === 'POST') {
      if (backend.failRevoke) return jsonRes(500, { error: 'revoke failed' })
      const c = backend.customers.get(decodeURIComponent(revMatch[1]))
      const sub = c?.subscriptions?.find((s: any) => String(s.id) === decodeURIComponent(revMatch[2]))
      if (!sub) return jsonRes(404, { error: 'Subscription not found on this key' })
      if (sub.status === 'revoked') return jsonRes(200, { ok: true, alreadyRevoked: true, subscription: sub })
      sub.status = 'revoked'
      return jsonRes(200, { ok: true, revoked: true, subscription: sub })
    }
    return jsonRes(404, { error: 'unmocked backend route: ' + url })
  }
  return realFetch(input, init)
}) as any

const makeEnv = () => ({
  API_BASE: 'http://license.test',
  WEBHOOK_SECRET: 'whsec',
  BOT_API_KEY: 'botkey',
  DISCORD_BOT_TOKEN: 'discordtoken',
  DB: { prepare } as any,
}) as any

// ---------- Fixtures ----------

const EXEC_PRODUCT = { id: 'prod-exec', name: 'Robrun Cheat External', license_product: 'executor' }
const SPOOF_PRODUCT = { id: 'prod-spoof', name: 'Spoofer (Temp)', license_product: 'spoofer' }
const PLAIN_PRODUCT = { id: 'prod-plain', name: 'Eac Emulator', license_product: null }

let grantSeq = 0
const addGrant = (over: Row = {}) => {
  const g = {
    id: ++grantSeq, member_id: 'm1', product_id: 'prod-exec', order_id: null,
    role_id: 'role-sub', revoked: 0, disabled: 0, expires_at: 9999999999,
    ...over,
  }
  db.grants.push(g)
  return g
}
const addOrder = (id: string, memberId = 'm1', status = 'paid') => {
  db.orders.push({ id, discord_member_id: memberId, status })
}
const addOrderItem = (orderId: string, productId: string, productName: string, over: Row = {}) => {
  db.order_items.push({
    id: db.order_items.length + 1, order_id: orderId, product_id: productId,
    product_name: productName, fulfillment_status: 'fulfilled', quantity: 1, ...over,
  })
}
const addCustomer = (discordId: string, subs: any[]) => {
  backend.customers.set(discordId, { discordId, frozen: false, banned: false, subscriptions: subs })
}
const sub = (id: string, product: string, status = 'active', over: Row = {}) => ({
  id, product, typeName: '1 Week', status, pending: false,
  expiresAt: new Date(Date.now() + 7 * 864e5).toISOString(), lifetime: false, ...over,
})

const discordRoleCalls = (method: string) => discordCalls.filter(c => c.method === method && c.url.includes('/roles/'))

beforeEach(() => {
  db.settings = [
    { key: 'discord_guild_id', value: 'guild1' },
    { key: 'discord_subscription_role_id', value: 'role-sub' },
  ]
  db.products = [EXEC_PRODUCT, SPOOF_PRODUCT, PLAIN_PRODUCT]
  db.grants = []
  db.orders = []
  db.order_items = []
  backend.customers.clear()
  backend.failCustomerGet = false
  backend.failRevoke = false
  discordCalls.length = 0
  grantSeq = 0
})

// ---------- Tests ----------

test('endProductAccess: revokes backend sub by exact id, then D1 grants; other product untouched', async () => {
  addOrder('o1')
  addOrderItem('o1', 'prod-exec', 'Robrun Cheat External')
  const g = addGrant({ order_id: 'o1' })
  addCustomer('m1', [sub('s-exec', 'executor'), sub('s-spoof', 'spoofer')])

  const r = await endProductAccess(makeEnv(), 'm1', 'prod-exec', { id: 'admin1', name: 'Admin' })
  assert.equal(r.ok, true)
  assert.equal(r.backend.revoked, 1)
  assert.equal(r.count, 1)

  const cust = backend.customers.get('m1')
  assert.equal(cust.subscriptions.find((s: any) => s.id === 's-exec').status, 'revoked')
  assert.equal(cust.subscriptions.find((s: any) => s.id === 's-spoof').status, 'active')
  assert.equal(db.grants.find(x => x.id === g.id).revoked, 1)

  // Other product still eligible -> role ends up KEPT. revokeGrant may
  // transiently DELETE it, but the final resync must PUT it back.
  const roleCalls = discordCalls.filter(c => c.url.includes('/roles/'))
  assert.equal(roleCalls[roleCalls.length - 1]?.method, 'PUT')
})

test('endProductAccess: backend failure leaves D1 grants and role untouched', async () => {
  addOrder('o1')
  addOrderItem('o1', 'prod-exec', 'Robrun Cheat External')
  const g = addGrant({ order_id: 'o1' })
  addCustomer('m1', [sub('s-exec', 'executor')])
  backend.failRevoke = true

  const r = await endProductAccess(makeEnv(), 'm1', 'prod-exec')
  assert.equal(r.ok, false)
  assert.equal(r.count, 0)
  assert.equal(db.grants.find(x => x.id === g.id).revoked, 0)
  assert.equal(backend.customers.get('m1').subscriptions[0].status, 'active')
})

test('endProductAccess: multiple grants for the product all revoked after backend verify', async () => {
  addOrder('o1'); addOrderItem('o1', 'prod-exec', 'Robrun Cheat External')
  addOrder('o2'); addOrderItem('o2', 'prod-exec', 'Robrun Cheat External')
  const g1 = addGrant({ order_id: 'o1' })
  const g2 = addGrant({ order_id: 'o2' })
  addCustomer('m1', [sub('s-exec', 'executor')])

  const r = await endProductAccess(makeEnv(), 'm1', 'prod-exec')
  assert.equal(r.ok, true)
  assert.equal(r.count, 2)
  assert.equal(db.grants.find(x => x.id === g1.id).revoked, 1)
  assert.equal(db.grants.find(x => x.id === g2.id).revoked, 1)
  assert.equal(backend.customers.get('m1').subscriptions[0].status, 'revoked')
})

test('endProductAccess: shared paid purchase NOT covered by grants blocks backend revoke', async () => {
  addOrder('o1'); addOrderItem('o1', 'prod-exec', 'Robrun Cheat External')
  const g = addGrant({ order_id: 'o1' })
  // Second paid+fulfilled order for the same product with NO grant —
  // its purchase still depends on the shared backend subscription.
  addOrder('o2'); addOrderItem('o2', 'prod-exec', 'Robrun Cheat External')
  addCustomer('m1', [sub('s-exec', 'executor')])

  const r = await endProductAccess(makeEnv(), 'm1', 'prod-exec')
  assert.equal(r.ok, false)
  assert.equal(r.backend.shared, true)
  assert.equal(db.grants.find(x => x.id === g.id).revoked, 0)
  assert.equal(backend.customers.get('m1').subscriptions[0].status, 'active')
})

test('endProductAccess: covered orders do not trigger the shared-purchase block', async () => {
  // Two paid orders, BOTH covered by grants being removed -> revoke proceeds.
  addOrder('o1'); addOrderItem('o1', 'prod-exec', 'Robrun Cheat External')
  addOrder('o2'); addOrderItem('o2', 'prod-exec', 'Robrun Cheat External')
  addGrant({ order_id: 'o1' })
  addGrant({ order_id: 'o2' })
  addCustomer('m1', [sub('s-exec', 'executor')])

  const r = await endProductAccess(makeEnv(), 'm1', 'prod-exec')
  assert.equal(r.ok, true)
  assert.equal(r.backend.revoked, 1)
})

test('endProductAccess: multiple backend subs for the product are each revoked by id', async () => {
  addOrder('o1'); addOrderItem('o1', 'prod-exec', 'Robrun Cheat External')
  addGrant({ order_id: 'o1' })
  addCustomer('m1', [sub('s1', 'executor'), sub('s2', 'executor', 'pending', { pending: true, expiresAt: null })])

  const r = await endProductAccess(makeEnv(), 'm1', 'prod-exec')
  assert.equal(r.ok, true)
  assert.equal(r.backend.revoked, 2)
  const subs = backend.customers.get('m1').subscriptions
  assert.ok(subs.every((s: any) => s.status === 'revoked'))
})

test('revokeBackendProductAccess: already-revoked subs are skipped (idempotent retry)', async () => {
  addOrder('o1'); addOrderItem('o1', 'prod-exec', 'Robrun Cheat External')
  addGrant({ order_id: 'o1' })
  addCustomer('m1', [sub('s-exec', 'executor', 'revoked')])

  const r1 = await revokeBackendProductAccess(makeEnv(), { memberId: 'm1', productId: 'prod-exec', productName: 'Robrun Cheat External' })
  assert.equal(r1.ok, true)
  assert.equal(r1.revoked, 0)
  assert.equal(r1.note, 'no live backend subscription')

  // Full path is idempotent too — second run finds nothing live.
  const r2 = await endProductAccess(makeEnv(), 'm1', 'prod-exec')
  assert.equal(r2.ok, true)
})

test('revokeSelectedBackendSub: revokes exact sub, keeps sibling same-product sub + grants', async () => {
  addOrder('o1'); addOrderItem('o1', 'prod-exec', 'Robrun Cheat External')
  const g = addGrant({ order_id: 'o1' })
  addCustomer('m1', [sub('s1', 'executor', 'active', { typeName: '1 Week' }), sub('s2', 'executor', 'active', { typeName: '1 Month' })])

  const r = await revokeSelectedBackendSub(makeEnv(), { memberId: 'm1', productId: 'prod-exec', productName: 'Robrun Cheat External', subId: 's1' })
  assert.equal(r.ok, true)
  assert.equal(r.revoked, true)
  const subs = backend.customers.get('m1').subscriptions
  assert.equal(subs.find((s: any) => s.id === 's1').status, 'revoked')
  assert.equal(subs.find((s: any) => s.id === 's2').status, 'active')
  // A live sub remains -> D1 grant must stay.
  assert.equal(r.remainingLive, 1)
  assert.equal(r.grantsRevoked, 0)
  assert.equal(db.grants.find(x => x.id === g.id).revoked, 0)
})

test('revokeSelectedBackendSub: last live sub + uncovered paid order -> shared block', async () => {
  addOrder('o1'); addOrderItem('o1', 'prod-exec', 'Robrun Cheat External')
  addGrant({ order_id: 'o1' })
  addOrder('o2'); addOrderItem('o2', 'prod-exec', 'Robrun Cheat External') // uncovered
  addCustomer('m1', [sub('s1', 'executor')])

  const r = await revokeSelectedBackendSub(makeEnv(), { memberId: 'm1', productId: 'prod-exec', productName: 'Robrun Cheat External', subId: 's1' })
  assert.equal(r.ok, false)
  assert.equal(r.shared, true)
  assert.equal(backend.customers.get('m1').subscriptions[0].status, 'active')
})

test('revokeSelectedBackendSub: stale/revoked/wrong-product selections rejected', async () => {
  addCustomer('m1', [sub('s1', 'executor', 'revoked'), sub('s2', 'spoofer')])
  const env = makeEnv()

  const stale = await revokeSelectedBackendSub(env, { memberId: 'm1', productId: 'prod-exec', productName: 'Robrun Cheat External', subId: 'nope' })
  assert.equal(stale.ok, false)
  assert.match(stale.error, /no longer exists/)

  const already = await revokeSelectedBackendSub(env, { memberId: 'm1', productId: 'prod-exec', productName: 'Robrun Cheat External', subId: 's1' })
  assert.equal(already.ok, false)
  assert.match(already.error, /already revoked/)

  const wrongProduct = await revokeSelectedBackendSub(env, { memberId: 'm1', productId: 'prod-exec', productName: 'Robrun Cheat External', subId: 's2' })
  assert.equal(wrongProduct.ok, false)
  assert.match(wrongProduct.error, /belongs to/)
})

test('endProductAccess: role removed only when no other access remains', async () => {
  addOrder('o1'); addOrderItem('o1', 'prod-exec', 'Robrun Cheat External')
  addGrant({ order_id: 'o1' })
  addCustomer('m1', [sub('s-exec', 'executor')])

  const r = await endProductAccess(makeEnv(), 'm1', 'prod-exec')
  assert.equal(r.ok, true)
  // Backend empty for member + no grants left -> role DELETE.
  assert.ok(discordRoleCalls('DELETE').length >= 1)
})

test('endProductAccess: product with no license mapping -> D1-only cleanup', async () => {
  addOrder('o1'); addOrderItem('o1', 'prod-plain', 'Eac Emulator')
  const g = addGrant({ order_id: 'o1', product_id: 'prod-plain' })

  const r = await endProductAccess(makeEnv(), 'm1', 'prod-plain')
  assert.equal(r.ok, true)
  assert.equal(r.backend.skipped, 'no license mapping')
  assert.equal(r.count, 1)
  assert.equal(db.grants.find(x => x.id === g.id).revoked, 1)
})

test('listProductBackendSubs: lists removable subs, excludes revoked', async () => {
  addCustomer('m1', [sub('s1', 'executor'), sub('s2', 'executor', 'revoked'), sub('s3', 'spoofer')])
  const list = await listProductBackendSubs(makeEnv(), 'm1', 'prod-exec', 'Robrun Cheat External')
  assert.equal(list.ok, true)
  assert.equal(list.backendProduct, 'executor')
  assert.deepEqual(list.subs.map((s: any) => s.id), ['s1'])
})
