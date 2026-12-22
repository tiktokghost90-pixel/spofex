import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert'
import { onRequestPost, onRequestGet } from './functions/api/order.ts'
import { onRequestPost as admin } from './functions/api/admin.ts'
import { pbkdf2Sync } from 'node:crypto'

const db = new DatabaseSync(':memory:')
db.exec(readFileSync('migrations/0001_init.sql', 'utf8'))
db.exec("INSERT INTO plans VALUES ('spotify', 1, 500)")
db.exec(readFileSync('migrations/0002_logins.sql', 'utf8'))
db.exec("INSERT INTO codes (product, months, code) VALUES ('spotify', 1, 'TEST-CODE')")
const DB = { prepare(sql) { let v = []; const s = {
  bind(...a) { v = a; return s }, async first() { return db.prepare(sql).get(...v) ?? null }, async all() { return { results: db.prepare(sql).all(...v) } }, async run() { db.prepare(sql).run(...v) } }; return s } }
const env = { DB, PROOFS: { async put() {} }, PAY_USDT_ADDRESS: 'x', PAY_USDT_NETWORK: 'TRC20', ADMIN_SALT: 's', ADMIN_PASSWORD_HASH: pbkdf2Sync('secret', 's', 100000, 32, 'sha256').toString('hex') }
const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'a.png')
const post = (extra = {}) => {
  const f = new FormData()
  for (const [k, v] of Object.entries({ product: 'spotify', months: '1', discord: 'user.one', method: 'usdt', txid: 'abcdef123456', proof: png, price: '0', ...extra })) f.set(k, v)
  return onRequestPost({ request: new Request('http://x/api/order', { method: 'POST', body: f }), env })
}

const first = await post()
assert.equal(first.status, 200)
const { token } = await first.json()
const status = await (await onRequestGet({ request: new Request(`http://x/api/order?token=${token}`), env })).json()
assert.equal(status.price_cents, 500)
assert.equal(status.status, 'pending')
assert.equal((await post()).status, 409)
assert.equal((await post({ txid: 'zzzzzzzz1', proof: new File(['hi'], 'a.png') })).status, 400)
assert.equal((await post({ txid: 'zzzzzzzz2', months: '99' })).status, 400)
const call = (password) => admin({ request: new Request('http://x/api/admin', { method: 'POST', body: JSON.stringify({ password, action: 'approve', token }) }), env })
assert.equal((await call('wrong')).status, 401)
await call('secret'); await call('secret')
const done = await (await onRequestGet({ request: new Request(`http://x/api/order?token=${token}`), env })).json()
assert.equal(done.status, 'approved')
assert.equal(done.code, 'TEST-CODE')
assert.equal((await post({ txid: 'newtxid12345' })).status, 409)
console.log('ALL PASSED')
