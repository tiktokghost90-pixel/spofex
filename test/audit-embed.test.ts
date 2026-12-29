// Audit log embed tests — verifies postAudit sends professional Discord
// embeds with correct colors, clickable mentions, allowed_mentions scoping,
// timestamps, and best-effort failure behavior.
//
// Run: node --import ./test/setup.mjs --test test/audit-embed.test.ts
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { postAudit } from '../functions/api/discord/lib'

const CHANNEL = '111222333444555666'
const ACTOR = '700000000000000001'
const CUSTOMER = '700000000000000002'

let channelSetting = CHANNEL
const posts: { url: string; body: any }[] = []
let failDiscord = false

globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input)
  if (url.startsWith('https://discord.com/')) {
    if (failDiscord) return { ok: false, status: 500, json: async () => ({}), text: async () => 'discord down' }
    posts.push({ url, body: JSON.parse(String(init?.body || '{}')) })
    return { ok: true, status: 200, json: async () => ({ id: 'msg1' }), text: async () => '{}' }
  }
  throw new Error(`unexpected fetch: ${url}`)
}) as any

const env: any = {
  DISCORD_BOT_TOKEN: 'test-bot-token',
  DB: {
    prepare: (sql: string) => ({
      bind: (...args: any[]) => ({
        first: async () => {
          if (sql.includes('FROM settings')) {
            const v = args[0] === 'discord_audit_channel_id' ? channelSetting : null
            return v ? { value: v } : null
          }
          return null
        },
        all: async () => ({ results: [] }),
        run: async () => ({ meta: {} }),
      }),
    }),
  },
}

beforeEach(() => {
  posts.length = 0
  channelSetting = CHANNEL
  failDiscord = false
})

test('success audit posts an embed with green color, mentions, timestamp', async () => {
  await postAudit(env, {
    action: 'Order payment approved',
    actor: 'adminuser', actorId: ACTOR, customerId: CUSTOMER,
    result: 'ok',
    fields: { Order: 'ORD-1', Product: 'Executor', Plan: 'Monthly' },
  })
  assert.equal(posts.length, 1)
  const { url, body } = posts[0]
  assert.ok(url.endsWith(`/channels/${CHANNEL}/messages`))
  assert.equal(body.content, undefined, 'mentions must live inside the embed, not content')
  assert.equal(body.embeds.length, 1)
  const e = body.embeds[0]
  assert.equal(e.color, 0x22c55e)
  assert.ok(e.title.includes('Order payment approved'))
  assert.ok(e.title.includes('✅'))
  assert.ok(e.description.includes(`<@${ACTOR}>`), 'actor mention missing')
  assert.ok(e.description.includes(`<@${CUSTOMER}>`), 'customer mention missing')
  assert.ok(e.timestamp, 'embed timestamp missing')
  assert.equal(e.footer.text, 'SpoFex Security Audit')
  const names = e.fields.map((f: any) => f.name)
  assert.ok(names.includes('Result') && names.includes('Order') && names.includes('Product'))
  assert.deepEqual(body.allowed_mentions, { parse: [], users: [ACTOR, CUSTOMER] })
})

test('failure result produces red embed', async () => {
  await postAudit(env, {
    action: 'Grant revoked', actor: 'admin', actorId: ACTOR,
    result: 'failed: backend revoke failed', fields: { Grant: '#12' },
  })
  const e = posts[0].body.embeds[0]
  assert.equal(e.color, 0xef4444)
  assert.ok(e.title.includes('❌'))
  assert.ok(e.fields[0].value.includes('Failed'))
})

test('warning/partial results produce orange embed', async () => {
  for (const result of ['warning: grant mirror — mismatch', 'fallback: no license mapping', 'role failed: missing perms']) {
    posts.length = 0
    await postAudit(env, { action: 'Test', actor: 'a', actorId: ACTOR, result, fields: {} })
    const e = posts[0].body.embeds[0]
    assert.equal(e.color, 0xf59e0b, `expected orange for "${result}"`)
    assert.ok(e.title.includes('⚠️'))
  }
})

test('customer ID auto-detected from fields.Customer snowflake', async () => {
  await postAudit(env, {
    action: 'Grant deactivated', actor: 'admin', actorId: ACTOR,
    result: 'ok', fields: { Customer: CUSTOMER, Product: 'Spoofer' },
  })
  const body = posts[0].body
  assert.ok(body.embeds[0].description.includes(`<@${CUSTOMER}>`))
  assert.ok(body.allowed_mentions.users.includes(CUSTOMER))
})

test('non-snowflake customer value is not mentioned', async () => {
  await postAudit(env, {
    action: 'Order approved', actor: 'admin', actorId: ACTOR,
    result: 'ok', fields: { Customer: 'someusername', Order: 'ORD-9' },
  })
  const body = posts[0].body
  assert.ok(!body.embeds[0].description.includes('someusername'), 'username must not be mentioned')
  assert.deepEqual(body.allowed_mentions.users, [ACTOR])
})

test('web admin actor without Discord ID posts text actor, no user ping', async () => {
  await postAudit(env, {
    action: 'Order refunded (admin panel)', actor: 'Admin panel',
    customerId: CUSTOMER, result: 'ok', fields: { Order: 'ORD-2' },
  })
  const body = posts[0].body
  const e = body.embeds[0]
  assert.ok(e.description.includes('**Actor:** Admin panel'))
  assert.ok(!e.description.includes('Admin panel</@') && !e.description.includes('<@admin'))
  assert.deepEqual(body.allowed_mentions.users, [CUSTOMER])
})

test('no audit channel configured → no Discord call', async () => {
  channelSetting = ''
  await postAudit(env, { action: 'X', actor: 'a', actorId: ACTOR, result: 'ok' })
  assert.equal(posts.length, 0)
})

test('Discord API failure is swallowed (best-effort)', async () => {
  failDiscord = true
  await postAudit(env, { action: 'X', actor: 'a', actorId: ACTOR, result: 'ok' })
  // resolves without throwing
})

test('empty/null fields are dropped from embed', async () => {
  await postAudit(env, {
    action: 'X', actor: 'a', actorId: ACTOR, result: 'ok',
    fields: { Order: 'ORD-1', RevokeError: null, Empty: '' },
  })
  const names = posts[0].body.embeds[0].fields.map((f: any) => f.name)
  assert.ok(names.includes('Order'))
  assert.ok(!names.includes('RevokeError') && !names.includes('Empty'))
})
