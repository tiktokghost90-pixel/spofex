// License Center permission tests — verifies the bot's EFFECTIVE channel
// permissions are computed with Discord's real algorithm (Administrator
// short-circuit, role overwrites, member overwrites) and that the admin
// discord_test diagnostic returns accurate PASS/FAIL detail.
//
// Run: node --import ./test/setup.mjs --test test/license-center.test.ts
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { inspectChannelAccess, botChannelPermissions, discordFetch } from '../functions/api/discord/lib'
import { handleAdminApi } from '../functions/api/admin-data'

const GUILD = '100000000000000001'
const CHANNEL = '200000000000000002'
const BOT = '300000000000000003'
const ADMIN_ROLE = '400000000000000004'
const OTHER_ROLE = '400000000000000005'
const TOKEN = 'test-admin-token'

// Discord permission bits
const VIEW = 1024n, SEND = 2048n, EMBED = 16384n, ADMIN = 8n
const VIEW_SEND_EMBED = (VIEW | SEND | EMBED).toString()

// ---------- Mutable Discord world ----------
const world = {
  channel: null as any,
  channelStatus: 200,
  channelCode: undefined as number | undefined,
  memberRoles: [ADMIN_ROLE] as string[],
  memberStatus: 200,
  roles: [] as any[],
  posts: [] as any[],
  deletes: [] as string[],
  postStatus: 200,
  postCode: undefined as number | undefined,
}

const discordError = (status: number, code?: number) => ({
  ok: false, status,
  json: async () => ({}),
  text: async () => JSON.stringify({ message: 'discord error', code }),
})
const discordOk = (body: any) => ({ ok: true, status: 200, json: async () => body, text: async () => '{}' })

globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input)
  if (!url.startsWith('https://discord.com/')) throw new Error(`unexpected fetch: ${url}`)
  const path = url.replace('https://discord.com/api/v10', '')

  if (path === '/users/@me') return discordOk({ id: BOT })
  if (path === `/guilds/${GUILD}/roles`) return discordOk(world.roles)
  if (path === `/guilds/${GUILD}/members/${BOT}`) {
    if (world.memberStatus !== 200) return discordError(world.memberStatus, world.memberCode as any)
    return discordOk({ user: { id: BOT }, roles: world.memberRoles })
  }
  if (path === `/channels/${CHANNEL}`) {
    if (world.channelStatus !== 200) return discordError(world.channelStatus, world.channelCode)
    return discordOk(world.channel)
  }
  if (path === `/channels/${CHANNEL}/messages` && (!init?.method || init.method === 'POST')) {
    if (world.postStatus !== 200) return discordError(world.postStatus, world.postCode)
    world.posts.push(JSON.parse(String(init?.body || '{}')))
    return discordOk({ id: 'msg-test-1' })
  }
  if (path === `/channels/${CHANNEL}/messages/msg-test-1` && init?.method === 'DELETE') {
    world.deletes.push(path)
    return { ok: true, status: 204, json: async () => null, text: async () => '' }
  }
  throw new Error(`unstubbed discord path: ${path} ${init?.method || 'GET'}`)
}) as any

// ---------- D1 stub (settings only) ----------
const settingsRows: Record<string, string> = {
  discord_guild_id: GUILD,
  license_center_channel_id: CHANNEL,
}
const env: any = {
  ADMIN_TOKEN: TOKEN,
  DISCORD_BOT_TOKEN: 'test-bot-token',
  DB: {
    prepare: (sql: string) => {
      const s = sql.replace(/\s+/g, ' ').trim()
      const make = (bound: any[]) => {
        const stmt: any = {
          bind: (...more: any[]) => make([...bound, ...more]),
          all: async () => {
            const args = bound
            if (s.startsWith('SELECT key, value FROM settings WHERE key IN')) {
              const keys = new Set(args.map(String))
              return { results: Object.entries(settingsRows).filter(([k]) => keys.has(k)).map(([key, value]) => ({ key, value })) }
            }
            return { results: [] }
          },
          first: async () => {
            const args = bound
            if (s === 'SELECT value FROM settings WHERE key = ?') {
              const v = settingsRows[String(args[0])]
              return v ? { value: v } : null
            }
            return null
          },
          run: async () => ({ meta: {} }),
        }
        return stmt
      }
      return make([])
    },
  },
}

const reset = () => {
  world.channel = { id: CHANNEL, guild_id: GUILD, type: 0, name: 'license-center', permission_overwrites: [] }
  world.channelStatus = 200; world.channelCode = undefined
  world.memberRoles = [ADMIN_ROLE]
  world.memberStatus = 200
  world.roles = [
    { id: GUILD, name: '@everyone', permissions: '0' },
    { id: ADMIN_ROLE, name: 'Admin', permissions: ADMIN.toString() }, // Administrator bit ONLY — the production bug
    { id: OTHER_ROLE, name: 'Member', permissions: '0' },
  ]
  world.posts = []; world.deletes = []
  world.postStatus = 200; world.postCode = undefined
}
beforeEach(reset)

// ---------- inspectChannelAccess ----------

test('Administrator role grants effective permissions (root-cause regression)', async () => {
  const r = await inspectChannelAccess(env, GUILD, CHANNEL, world.channel)
  assert.equal(r.ok, true, r.message)
  assert.equal(r.bot_user_id, BOT)
  assert.deepEqual(r.missing_permissions, [])
})

test('explicit role permissions pass without Administrator', async () => {
  world.roles[1].permissions = VIEW_SEND_EMBED
  const r = await inspectChannelAccess(env, GUILD, CHANNEL, world.channel)
  assert.equal(r.ok, true, r.message)
})

test('@everyone deny overwrite removes Send Messages → reports exact missing name', async () => {
  world.memberRoles = [OTHER_ROLE] // non-admin: Administrator bypasses overwrites
  world.roles[2].permissions = VIEW_SEND_EMBED
  world.roles[0].permissions = VIEW_SEND_EMBED // @everyone has all three
  world.channel.permission_overwrites = [
    { id: GUILD, type: 0, deny: SEND.toString(), allow: '0' },
  ]
  const r = await inspectChannelAccess(env, GUILD, CHANNEL, world.channel)
  assert.equal(r.ok, false)
  assert.deepEqual(r.missing_permissions, ['Send Messages'])
  assert.match(r.message || '', /Send Messages/)
})

test('member overwrite deny is applied last and wins', async () => {
  world.memberRoles = [OTHER_ROLE]
  world.roles[2].permissions = VIEW_SEND_EMBED
  world.roles[0].permissions = VIEW_SEND_EMBED
  world.channel.permission_overwrites = [
    { id: BOT, type: 1, deny: EMBED.toString(), allow: '0' },
  ]
  const r = await inspectChannelAccess(env, GUILD, CHANNEL, world.channel)
  assert.equal(r.ok, false)
  assert.deepEqual(r.missing_permissions, ['Embed Links'])
})

test('role overwrite allow can grant permissions missing from base roles', async () => {
  world.roles[0].permissions = '0'
  world.roles[1].permissions = VIEW.toString() // admin role only View Channel
  world.channel.permission_overwrites = [
    { id: ADMIN_ROLE, type: 0, allow: (SEND | EMBED).toString(), deny: '0' },
  ]
  const r = await inspectChannelAccess(env, GUILD, CHANNEL, world.channel)
  assert.equal(r.ok, true, r.message)
})

test('bot not in guild → bot_not_in_guild stage with bot user id', async () => {
  world.memberStatus = 404
  const r = await inspectChannelAccess(env, GUILD, CHANNEL, world.channel)
  assert.equal(r.ok, false)
  assert.equal(r.stage, 'bot_not_in_guild')
  assert.equal(r.bot_user_id, BOT)
  assert.match(r.message || '', /not a member/)
})

test('unknown channel (Discord 10003) → channel_fetch with clear message', async () => {
  world.channelStatus = 404; world.channelCode = 10003
  const r = await inspectChannelAccess(env, GUILD, CHANNEL)
  assert.equal(r.ok, false)
  assert.equal(r.stage, 'channel_fetch')
  assert.equal(r.discord_code, 10003)
  assert.match(r.message || '', /Unknown Channel/)
})

test('missing access (Discord 50001) is distinguished from unknown channel', async () => {
  world.channelStatus = 403; world.channelCode = 50001
  const r = await inspectChannelAccess(env, GUILD, CHANNEL)
  assert.equal(r.stage, 'channel_fetch')
  assert.equal(r.discord_code, 50001)
  assert.match(r.message || '', /Missing Access/)
})

test('channel in a different guild → wrong_guild', async () => {
  world.channel.guild_id = '999999999999999999'
  const r = await inspectChannelAccess(env, GUILD, CHANNEL, world.channel)
  assert.equal(r.stage, 'wrong_guild')
})

test('thread channel requires Send Messages in Threads', async () => {
  world.channel.type = 11 // public thread
  world.memberRoles = [OTHER_ROLE] // non-admin member
  world.roles[2].permissions = VIEW_SEND_EMBED // lacks SEND_MESSAGES_IN_THREADS
  const r = await inspectChannelAccess(env, GUILD, CHANNEL, world.channel, { channelTypes: [0, 5, 10, 11, 12] })
  assert.equal(r.ok, false)
  assert.deepEqual(r.missing_permissions, ['Send Messages in Threads'])
})

test('discordFetch exposes Discord error code/status on failure', async () => {
  world.channelStatus = 403; world.channelCode = 50013
  await assert.rejects(
    () => discordFetch(env, `/channels/${CHANNEL}`),
    (e: any) => e.discordCode === 50013 && e.discordStatus === 403
  )
})

test('botChannelPermissions wrapper returns ok/missing + report', async () => {
  const good = await botChannelPermissions(env, GUILD, CHANNEL, world.channel)
  assert.equal(good.ok, true)
  world.roles[0].permissions = '0'
  world.roles[1].permissions = '0'
  const bad = await botChannelPermissions(env, GUILD, CHANNEL, world.channel)
  assert.equal(bad.ok, false)
  assert.match(bad.missing, /View Channel/)
})

// ---------- admin discord_test action ----------

const adminReq = (payload: any) => new Request('https://spofex.shop/api/admin/discord_test', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
  body: JSON.stringify(payload),
})

test('discord_test PASS: reports channel, bot id, effective permissions', async () => {
  const res = await handleAdminApi(adminReq({ post_test: true }), env, 'discord_test')
  assert.equal(res.status, 200)
  const body: any = await res.json()
  assert.equal(body.ok, true)
  assert.equal(body.channel_id, CHANNEL)
  assert.equal(body.bot_user_id, BOT)
  assert.ok(body.effective_permissions?.startsWith('0x'))
  assert.equal(body.post_test.ok, true)
  assert.equal(body.post_test.deleted, true)
  assert.equal(world.posts.length, 1)
  assert.equal(world.posts[0].allowed_mentions.parse.length, 0)
  assert.equal(world.deletes.length, 1)
})

test('discord_test FAIL: missing permissions named exactly, no post attempted', async () => {
  // Non-admin bot: base roles grant all three, but a member-level deny
  // overwrite on Send Messages must be reflected in the result.
  world.roles[0].permissions = VIEW.toString()
  world.roles[1].permissions = VIEW_SEND_EMBED
  world.channel.permission_overwrites = [
    { id: BOT, type: 1, deny: SEND.toString(), allow: '0' },
  ]
  const res = await handleAdminApi(adminReq({ post_test: true }), env, 'discord_test')
  const body: any = await res.json()
  assert.equal(body.ok, false)
  assert.deepEqual(body.missing_permissions, ['Send Messages'])
  assert.equal(world.posts.length, 0) // never attempted a doomed post
})

test('discord_test rejects invalid channel ID before hitting Discord', async () => {
  const res = await handleAdminApi(adminReq({ channel_id: 'not-a-snowflake' }), env, 'discord_test')
  assert.equal(res.status, 400)
  const body: any = await res.json()
  assert.equal(body.ok, false)
  assert.match(body.error, /Invalid channel ID/)
})

test('discord_test requires admin token', async () => {
  const res = await handleAdminApi(new Request('https://x/api/admin/discord_test', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  }), env, 'discord_test')
  assert.equal(res.status, 401)
})

test('discord_test post failure reports Discord API code', async () => {
  world.postStatus = 403; world.postCode = 50013
  const res = await handleAdminApi(adminReq({ post_test: true }), env, 'discord_test')
  const body: any = await res.json()
  assert.equal(body.ok, false)
  assert.equal(body.post_test.ok, false)
  assert.equal(body.post_test.discord_code, 50013)
})
