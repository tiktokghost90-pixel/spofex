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

// ---------- Deferred-response helpers ----------
// Discord requires an initial response within ~3s. We defer immediately,
// then finish work in ctx.waitUntil() and edit/follow up via the webhook.

const appId = (env: Env) => (env as any).DISCORD_APPLICATION_ID || ''

// Edit the deferred original response (@original). For component
// interactions (type 5 defer) this edits the order message itself.
const editOriginal = (env: Env, token: string, body: any) =>
  discordFetch(env, `/webhooks/${appId(env)}/${token}/messages/@original`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })

// Ephemeral follow-up visible only to the user who clicked/ran the command
const followup = (env: Env, token: string, content: string) =>
  discordFetch(env, `/webhooks/${appId(env)}/${token}`, {
    method: 'POST',
    body: JSON.stringify({ content, flags: 64 }),
  })

const safeFollowup = async (env: Env, token: string, content: string) => {
  try { await followup(env, token, content) } catch (e) { console.error('Followup failed:', e) }
}

const safeEditOriginal = async (env: Env, token: string, content: string) => {
  try { await editOriginal(env, token, { content, components: [] }) } catch (e) { console.error('Edit original failed:', e) }
}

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

const handleButton = async (env: Env, interaction: any, request: Request, ctx?: ExecutionContext) => {
  const customId: string = interaction.data?.custom_id || ''
  const m = customId.match(/^order_(accept|reject):(.+)$/)
  if (!m) return reply('Unknown action.')

  const [, action, orderId] = m
  const guildId = interaction.guild_id
  const userId = interaction.member?.user?.id
  const token = interaction.token

  // Defer as an updated message immediately, then work in the background
  const deferred = json({ type: 5 }) // DEFERRED_UPDATE_MESSAGE

  const work = async () => {
    try {
      if (!guildId || !userId) {
        await safeEditOriginal(env, token, 'This can only be used inside the server.')
        return
      }
      if (!(await isAdmin(env, guildId, userId))) {
        await safeFollowup(env, token, '⛔ You need the admin role to do that.')
        return
      }

      const status = action === 'accept' ? 'paid' : 'cancelled'
      const origin = new URL(request.url).origin
      const result = status === 'paid'
        ? await acceptOrderWithGrant(env, orderId, origin)
        : await updateOrderStatus(env, orderId, status, origin)

      if (!result.ok) {
        await safeEditOriginal(env, token, `⚠️ ${result.error || 'Failed'}`)
      } else if (result.already) {
        await safeEditOriginal(env, token, `ℹ️ Order was already **${result.status}**.`)
      } else {
        const label = status === 'paid' ? '✅ Accepted — order paid' : '❌ Rejected — order cancelled'
        await safeEditOriginal(env, token, label)
      }

      // Surface partial failures (ticket/role) to the admin only
      const problems = [
        (result as any).ticketError && `Ticket creation failed: ${(result as any).ticketError}`,
        (result as any).grantError && `Role grant failed: ${(result as any).grantError}`,
      ].filter(Boolean)
      if (problems.length) await safeFollowup(env, token, '⚠️ ' + problems.join('\n'))
    } catch (e) {
      console.error('Button handling failed:', e)
      await safeFollowup(env, token, 'Something went wrong processing that.')
    }
  }

  if (ctx?.waitUntil) ctx.waitUntil(work())
  else await work()
  return deferred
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

const handleGiveAccess = async (env: Env, interaction: any, ctx?: ExecutionContext) => {
  const token = interaction.token

  // Defer ephemerally, then run the grant in the background
  const deferred = json({ type: 6, data: { flags: 64 } }) // DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE (ephemeral)

  const work = async () => {
    const guildId = interaction.guild_id
    const userId = interaction.member?.user?.id
    try {
      if (!guildId || !userId) {
        await safeEditOriginal(env, token, 'This can only be used inside the server.')
        return
      }
      if (!(await isAdmin(env, guildId, userId))) {
        await safeEditOriginal(env, token, '⛔ You need the admin role to do that.')
        return
      }

      const opts = interaction.data?.options || []
      const get = (name: string) => opts.find((o: any) => o.name === name)?.value
      const member = opts.find((o: any) => o.name === 'member')
      const memberId = member?.user?.id || member?.value
      const memberName = member?.user?.username || member?.user?.global_name
      const planId = Number(get('plan'))
      const amount = get('duration') != null ? Number(get('duration')) : undefined
      const unit = get('unit') || undefined

      if (!memberId || !planId) {
        await safeEditOriginal(env, token, 'Missing member or plan.')
        return
      }

      const result = await grantAccess(env, { memberId, memberName, planId, amount, unit })
      if (!result.ok) {
        await safeEditOriginal(env, token, `⚠️ ${result.error}`)
        return
      }

      const until = `<t:${result.expiresAt}:F>`
      await safeEditOriginal(
        env, token,
        result.extended
          ? `♻️ Extended **${result.productName} — ${result.planLabel}** for <@${memberId}> until ${until}`
          : `✅ Gave **${result.productName} — ${result.planLabel}** to <@${memberId}> until ${until}`
      )
    } catch (e) {
      console.error('giveaccess failed:', e)
      await safeEditOriginal(env, token, 'Something went wrong processing that.')
    }
  }

  if (ctx?.waitUntil) ctx.waitUntil(work())
  else await work()
  return deferred
}

export async function onRequestPost({ request, env, ctx }: { request: Request; env: Env; ctx?: ExecutionContext }) {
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
      if (name === 'giveaccess') return handleGiveAccess(env, interaction, ctx)
      return reply('Unknown command.')
    }

    // MESSAGE_COMPONENT (buttons)
    if (interaction.type === 3) {
      return handleButton(env, interaction, request, ctx)
    }

    return json({ error: 'Unhandled interaction type' }, 400)
  } catch (e) {
    console.error('Interaction error:', e)
    return reply('Something went wrong processing that.')
  }
}
