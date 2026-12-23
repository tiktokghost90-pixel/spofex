import type { Env } from '../../../types/env'
import { discordFetch, getDiscordSettings, updateOrderStatus } from './lib'
import { grantAccess, ensureCommandsRegistered, acceptOrderWithGrant } from './grants'

const hexToBytes = (hex: string) => {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < hex.length; i += 2) bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16)
  return bytes
}

// Ed25519 verify: signature over (timestamp + raw body) with the app's public key
const verifySignature = async (env: Env, signature: string, timestamp: string, rawBody: string) => {
  const publicKeyHex = (env as any).DISCORD_PUBLIC_KEY
  if (!publicKeyHex) {
    console.error('DISCORD_PUBLIC_KEY not configured — rejecting interaction')
    return false
  }
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      hexToBytes(publicKeyHex) as BufferSource,
      { name: 'Ed25519' },
      false,
      ['verify']
    )
    const message = new TextEncoder().encode(timestamp + rawBody)
    return await crypto.subtle.verify('Ed25519', key, hexToBytes(signature) as BufferSource, message)
  } catch (e) {
    console.error('Signature verification error:', e)
    return false
  }
}

const json = (body: any, status = 200) =>
  Response.json(body, { status, headers: { 'content-type': 'application/json' } })

const reply = (content: string, ephemeral = true, extra: any = {}) => json({
  type: 4, // CHANNEL_MESSAGE_WITH_SOURCE
  data: { content, ephemeral, ...extra },
})

const updateMessage = (content: string) => json({
  type: 7, // UPDATE_MESSAGE
  data: { content, components: [] },
})

// Check the clicking user has the admin role in this guild
const isAdmin = async (env: Env, guildId: string, userId: string) => {
  const s = await getDiscordSettings(env)
  if (!s.adminRoleId) return false
  try {
    const member: any = await discordFetch(env, `/guilds/${guildId}/members/${userId}`)
    return Array.isArray(member?.roles) && member.roles.includes(s.adminRoleId)
  } catch {
    return false
  }
}

const handleButton = async (env: Env, interaction: any, request: Request) => {
  const customId: string = interaction.data?.custom_id || ''
  const m = customId.match(/^order_(accept|reject):(.+)$/)
  if (!m) return reply('Unknown action.')

  const [, action, orderId] = m
  const guildId = interaction.guild_id
  const userId = interaction.member?.user?.id

  if (!guildId || !userId) return reply('This can only be used inside the server.')
  if (!(await isAdmin(env, guildId, userId))) {
    return reply('⛔ You need the admin role to do that.')
  }

  const status = action === 'accept' ? 'paid' : 'cancelled'
  const origin = new URL(request.url).origin
  const result = status === 'paid'
    ? await acceptOrderWithGrant(env, orderId, origin)
    : await updateOrderStatus(env, orderId, status, origin)

  if (!result.ok) return updateMessage(`⚠️ ${result.error || 'Failed'}`)
  if (result.already) return updateMessage(`ℹ️ Order was already **${result.status}**.`)

  const label = status === 'paid' ? '✅ Accepted — order paid' : '❌ Rejected — order cancelled'
  return updateMessage(label)
}

// Autocomplete for /giveaccess plan option — searches D1 products+plans
const handleAutocomplete = async (env: Env, interaction: any) => {
  const focused = interaction.data?.options?.find((o: any) => o.focused)
  if (interaction.data?.name !== 'giveaccess' || focused?.name !== 'plan') {
    return json({ type: 8, data: { choices: [] } })
  }
  const query = `%${(focused.value || '').toLowerCase()}%`
  const rows = await env.DB.prepare(
    `SELECT pl.id, pl.label, p.name as product_name
     FROM plans pl JOIN products p ON pl.product_id = p.id
     WHERE pl.visible = 1 AND p.visible = 1
       AND (LOWER(pl.label) LIKE ? OR LOWER(p.name) LIKE ?)
     ORDER BY p.name, pl.duration_value LIMIT 25`
  ).bind(query, query).all<any>()

  return json({
    type: 8,
    data: {
      choices: rows.results.map((r: any) => ({
        name: `${r.product_name} — ${r.label}`.slice(0, 100),
        value: String(r.id),
      })),
    },
  })
}

const handleGiveAccess = async (env: Env, interaction: any) => {
  const guildId = interaction.guild_id
  const userId = interaction.member?.user?.id
  if (!guildId || !userId) return reply('This can only be used inside the server.')
  if (!(await isAdmin(env, guildId, userId))) {
    return reply('⛔ You need the admin role to do that.')
  }

  const opts = interaction.data?.options || []
  const get = (name: string) => opts.find((o: any) => o.name === name)?.value
  const member = opts.find((o: any) => o.name === 'member')
  const memberId = member?.user?.id || member?.value
  const memberName = member?.user?.username || member?.user?.global_name
  const planId = Number(get('plan'))
  const amount = get('duration') != null ? Number(get('duration')) : undefined
  const unit = get('unit') || undefined

  if (!memberId || !planId) return reply('Missing member or plan.')

  const result = await grantAccess(env, { memberId, memberName, planId, amount, unit })
  if (!result.ok) return reply(`⚠️ ${result.error}`)

  const until = `<t:${result.expiresAt}:F>`
  return reply(
    result.extended
      ? `♻️ Extended **${result.productName} — ${result.planLabel}** for <@${memberId}> until ${until}`
      : `✅ Gave **${result.productName} — ${result.planLabel}** to <@${memberId}> until ${until}`
  )
}

export async function onRequestPost({ request, env }: { request: Request; env: Env }) {
  const signature = request.headers.get('x-signature-ed25519') || ''
  const timestamp = request.headers.get('x-signature-timestamp') || ''
  const rawBody = await request.text()

  if (!signature || !timestamp || !(await verifySignature(env, signature, timestamp, rawBody))) {
    return json({ error: 'Invalid request signature' }, 401)
  }

  let interaction: any
  try {
    interaction = JSON.parse(rawBody)
  } catch {
    return json({ error: 'Bad payload' }, 400)
  }

  await ensureCommandsRegistered(env)

  try {
    // PING
    if (interaction.type === 1) return json({ type: 1 })

    // Slash command autocomplete
    if (interaction.type === 4) return handleAutocomplete(env, interaction)

    // APPLICATION_COMMAND
    if (interaction.type === 2) {
      const name = interaction.data?.name
      if (name === 'giveaccess') return handleGiveAccess(env, interaction)
      return reply('Unknown command.')
    }

    // MESSAGE_COMPONENT (buttons)
    if (interaction.type === 3) {
      return handleButton(env, interaction, request)
    }

    return json({ error: 'Unhandled interaction type' }, 400)
  } catch (e) {
    console.error('Interaction error:', e)
    return reply('Something went wrong processing that.')
  }
}
