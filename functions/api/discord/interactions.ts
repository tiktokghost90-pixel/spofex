import type { Env } from '../../../types/env'
import { discordFetch, getDiscordSettings, updateOrderStatus, createTicketForOrder, markOrderMessagePaid, getOrderItems } from './lib'
import { grantAccess, acceptOrderWithGrant, revokeGrant, buildGrantsView, setGrantDisabled, assignSubscriptionRole } from './grants'

const hexToBytes = (hex: string) => {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < hex.length; i += 2) bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16)
  return bytes
}

// Ed25519 verify: signature over (timestamp + raw body) with the app's public key
const verifySignature = async (env: Env, signature: string, timestamp: string, rawBody: string) => {
  const publicKeyHex = ((env as any).DISCORD_PUBLIC_KEY || '').trim()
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

const appId = (env: Env) => ((env as any).DISCORD_APPLICATION_ID || '').trim()

// The interaction payload carries the authoritative application_id —
// prefer it over the secret (a wrong secret caused 404 Unknown Webhook).
const whAppId = (interaction: any, env: Env) => interaction.application_id || appId(env)

// Edit the deferred original response (@original). For component
// interactions (type 5 defer) this edits the order message itself.
const editOriginal = (env: Env, app: string, token: string, body: any) =>
  discordFetch(env, `/webhooks/${app}/${token}/messages/@original`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })

// Ephemeral follow-up visible only to the user who clicked/ran the command
const followup = (env: Env, app: string, token: string, content: string) =>
  discordFetch(env, `/webhooks/${app}/${token}`, {
    method: 'POST',
    body: JSON.stringify({ content, flags: 64 }),
  })

const safeFollowup = async (env: Env, app: string, token: string, content: string) => {
  try { await followup(env, app, token, content) } catch (e) { console.error('Followup failed:', e) }
}

const safeEditOriginal = async (env: Env, app: string, token: string, content: string) => {
  try { await editOriginal(env, app, token, { content, components: [] }) } catch (e) { console.error('Edit original failed:', e) }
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

// Defer a component interaction as an ephemeral message update (type 6 + flags 64)
const deferEphemeral = () => json({ type: 6, data: { flags: 64 } })

const handleButton = async (env: Env, interaction: any, request: Request, ctx?: ExecutionContext) => {
  const customId: string = interaction.data?.custom_id || ''
  const guildId = interaction.guild_id
  const userId = interaction.member?.user?.id
  const token = interaction.token
  const channelId = interaction.channel_id
  const app = whAppId(interaction, env)

  // "Close ticket" on a ticket message → ephemeral confirm prompt
  if (customId === 'ticket_close') {
    const deferred = deferEphemeral()
    const work = async () => {
      try {
        if (!guildId || !userId) {
          await safeEditOriginal(env, app, token, 'This can only be used inside the server.')
          return
        }
        if (!(await isAdmin(env, guildId, userId))) {
          await safeEditOriginal(env, app, token, '⛔ You need the admin role to do that.')
          return
        }
        await editOriginal(env, app, token, {
          content: 'Close this ticket? This will **delete the channel**.',
          components: [{
            type: 1,
            components: [
              { type: 2, style: 4, label: 'Yes, close ticket', custom_id: 'ticket_confirm' },
              { type: 2, style: 2, label: 'Cancel', custom_id: 'ticket_cancel' },
            ],
          }],
        })
      } catch (e) {
        console.error('ticket_close failed:', e)
        await safeEditOriginal(env, app, token, 'Something went wrong.')
      }
    }
    if (ctx?.waitUntil) ctx.waitUntil(work()); else await work()
    return deferred
  }

  // Confirm/cancel buttons live on that ephemeral message
  if (customId === 'ticket_cancel') {
    const deferred = deferEphemeral()
    const work = async () => { await safeEditOriginal(env, app, token, 'Cancelled — ticket stays open.') }
    if (ctx?.waitUntil) ctx.waitUntil(work()); else await work()
    return deferred
  }
  if (customId === 'ticket_confirm') {
    const deferred = deferEphemeral()
    const work = async () => {
      try {
        if (guildId && userId && !(await isAdmin(env, guildId, userId))) {
          await safeEditOriginal(env, app, token, '⛔ You need the admin role to do that.')
          return
        }
        if (!channelId) { await safeEditOriginal(env, app, token, 'Could not determine the channel.'); return }
        await safeEditOriginal(env, app, token, '✅ Ticket closed.')
        await discordFetch(env, `/channels/${channelId}`, { method: 'DELETE' })
      } catch (e) {
        console.error('Ticket close failed:', e)
        await safeEditOriginal(env, app, token, `⚠️ Failed to close ticket: ${e instanceof Error ? e.message : e}`)
      }
    }
    if (ctx?.waitUntil) ctx.waitUntil(work()); else await work()
    return deferred
  }

  // /grants paging + revoke/activate buttons
  if (customId.startsWith('grants_page:') || customId.startsWith('grant_revoke:') || customId.startsWith('grant_toggle:')) {
    const deferred = json({ type: 5 }) // DEFERRED_UPDATE_MESSAGE — edits the /grants message
    const work = async () => {
      try {
        if (!guildId || !userId || !(await isAdmin(env, guildId, userId))) {
          await safeFollowup(env, app, token, '⛔ You need the admin role to do that.')
          return
        }
        let page = 0
        if (customId.startsWith('grants_page:')) {
          page = parseInt(customId.split(':')[1], 10) || 0
        } else {
          const [, idStr, pageStr] = customId.split(':')
          page = parseInt(pageStr, 10) || 0
          if (customId.startsWith('grant_toggle:')) {
            const grant: any = await env.DB.prepare('SELECT disabled FROM grants WHERE id = ?').bind(Number(idStr)).first()
            if (!grant) { await safeFollowup(env, app, token, '⚠️ Grant not found'); return }
            const toggleResult = await setGrantDisabled(env, Number(idStr), !grant.disabled)
            if (!toggleResult.ok) {
              await safeFollowup(env, app, token, `⚠️ ${toggleResult.error || 'Toggle failed'}`)
              return
            }
          } else {
            const revokeResult = await revokeGrant(env, Number(idStr))
            if (!revokeResult.ok) {
              await safeFollowup(env, app, token, `⚠️ ${revokeResult.error || 'Revoke failed'}`)
              return
            }
          }
        }
        const view = await buildGrantsView(env, page)
        await editOriginal(env, app, token, view)
      } catch (e) {
        console.error('Grants interaction failed:', e)
        await safeFollowup(env, app, token, 'Something went wrong.')
      }
    }
    if (ctx?.waitUntil) ctx.waitUntil(work()); else await work()
    return deferred
  }

  // "Open ticket" on an order message → private support ticket (no grant, stays pending)
  if (customId.startsWith('order_ticket:')) {
    const orderId = customId.split(':')[1]
    const deferred = json({ type: 5 }) // DEFERRED_UPDATE_MESSAGE
    const work = async () => {
      try {
        if (!guildId || !userId || !(await isAdmin(env, guildId, userId))) {
          await safeFollowup(env, app, token, '⛔ You need the admin role to do that.')
          return
        }
        const order: any = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first()
        if (!order) { await safeEditOriginal(env, app, token, '⚠️ Order not found.'); return }

        const ticketLink = (chId: string) => `https://discord.com/channels/${guildId}/${chId}`

        if (order.ticket_channel_id) {
          await safeEditOriginal(env, app, token, `🎫 Ticket already open for this order: ${ticketLink(order.ticket_channel_id)}`)
          return
        }

        const full: any = await env.DB.prepare(
          `SELECT o.*, p.name as product_name, pl.label as plan_label
           FROM orders o JOIN products p ON o.product_id = p.id JOIN plans pl ON o.plan_id = pl.id
           WHERE o.id = ?`
        ).bind(orderId).first()
        const channelId = await createTicketForOrder(env, full || order, new URL(request.url).origin, { support: true })
        if (!channelId) { await safeEditOriginal(env, app, token, '⚠️ Could not create ticket — check Discord settings.'); return }
        await env.DB.prepare('UPDATE orders SET ticket_channel_id = ? WHERE id = ?').bind(channelId, orderId).run()
        await safeEditOriginal(env, app, token, `🎫 Ticket opened: ${ticketLink(channelId)}`)
      } catch (e) {
        console.error('order_ticket failed:', e)
        await safeFollowup(env, app, token, `⚠️ ${e instanceof Error ? e.message : 'Failed to open ticket'}`)
      }
    }
    if (ctx?.waitUntil) ctx.waitUntil(work()); else await work()
    return deferred
  }

  // "Give access" inside a support ticket → mark paid + grant role (once)
  if (customId.startsWith('ticket_grant:')) {
    const orderId = customId.split(':')[1]
    const deferred = json({ type: 5 })
    const work = async () => {
      try {
        if (!guildId || !userId || !(await isAdmin(env, guildId, userId))) {
          await safeFollowup(env, app, token, '⛔ You need the admin role to do that.')
          return
        }
        const order: any = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first()
        if (!order) { await safeEditOriginal(env, app, token, '⚠️ Order not found.'); return }
        if (order.status !== 'pending') {
          await editOriginal(env, app, token, {
            content: `ℹ️ Order **${order.short_id || orderId}** is already **${order.status}** — access was already processed.`,
            components: [{ type: 1, components: [{ type: 2, style: 4, label: '🔒 Close ticket', custom_id: 'ticket_close' }] }],
          })
          return
        }

        const origin = new URL(request.url).origin
        // Mark paid without auto-grant, then grant once explicitly
        const result = await updateOrderStatus(env, orderId, 'paid', origin, { skipTicket: true })
        if (!result.ok) { await safeEditOriginal(env, app, token, `⚠️ ${result.error || 'Failed'}`); return }
        // Reflect Paid on the #orders message too
        await markOrderMessagePaid(env, orderId)

        // Give the role + subscription grant for every plan in the order
        let grantNote = ''
        if (order.discord_member_id) {
          const items = await getOrderItems(env, orderId)
          const planIds = items?.length
            ? [...new Set(items.map((i: any) => i.plan_id))]
            : [order.plan_id]
          const errors: string[] = []
          for (const planId of planIds) {
            const g = await grantAccess(env, {
              memberId: order.discord_member_id,
              memberName: order.discord,
              planId,
              orderId,
            })
            if (!g.ok) errors.push(g.error || 'grant failed')
          }
          if (errors.length) grantNote = `\n⚠️ Role grant failed: ${errors.join('; ')}`
        } else {
          grantNote = '\n_No verified Discord member on this order — role not assigned._'
        }

        await editOriginal(env, app, token, {
          content: `✅ **Access granted** — order **${order.short_id || orderId}** marked **Paid**.${grantNote}`,
          components: [{ type: 1, components: [{ type: 2, style: 4, label: '🔒 Close ticket', custom_id: 'ticket_close' }] }],
        })
      } catch (e) {
        console.error('ticket_grant failed:', e)
        await safeFollowup(env, app, token, `⚠️ ${e instanceof Error ? e.message : 'Failed'}`)
      }
    }
    if (ctx?.waitUntil) ctx.waitUntil(work()); else await work()
    return deferred
  }

  // Accept / Reject order buttons
  const m = customId.match(/^order_(accept|reject):(.+)$/)
  if (!m) return reply('Unknown action.')

  const [, action, orderId] = m

  // Defer as an updated message immediately, then work in the background
  const deferred = json({ type: 5 }) // DEFERRED_UPDATE_MESSAGE

  const work = async () => {
    try {
      if (!guildId || !userId) {
        await safeEditOriginal(env, app, token, 'This can only be used inside the server.')
        return
      }
      if (!(await isAdmin(env, guildId, userId))) {
        await safeFollowup(env, app, token, '⛔ You need the admin role to do that.')
        return
      }

      const status = action === 'accept' ? 'paid' : 'cancelled'
      const origin = new URL(request.url).origin
      const result = status === 'paid'
        ? await acceptOrderWithGrant(env, orderId, origin)
        : await updateOrderStatus(env, orderId, status, origin)

      if (!result.ok) {
        await safeEditOriginal(env, app, token, `⚠️ ${result.error || 'Failed'}`)
      } else if (result.already) {
        await safeEditOriginal(env, app, token, `ℹ️ Order was already **${result.status}**.`)
      } else {
        const label = status === 'paid' ? '✅ Accepted — order paid' : '❌ Rejected — order cancelled'
        await safeEditOriginal(env, app, token, label)
      }

      // Surface partial failures (ticket/role) to the admin only
      const problems = [
        (result as any).ticketError && `Ticket creation failed: ${(result as any).ticketError}`,
        (result as any).grantError && `Role grant failed: ${(result as any).grantError}`,
      ].filter(Boolean)
      if (problems.length) await safeFollowup(env, app, token, '⚠️ ' + problems.join('\n'))
    } catch (e) {
      console.error('Button handling failed:', e)
      await safeFollowup(env, app, token, 'Something went wrong processing that.')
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

// /giveaccess — save the grant (D1 only), reply immediately, then assign
// the Discord role in the background and edit the reply with the outcome.
const handleGiveAccess = async (env: Env, interaction: any, ctx?: ExecutionContext) => {
  const app = whAppId(interaction, env)
  const token = interaction.token
  const guildId = interaction.guild_id
  const userId = interaction.member?.user?.id

  try {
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

    // D1-only grant save — fast, safe to await before responding
    const result = await grantAccess(env, { memberId, memberName, planId, amount, unit, skipRole: true })
    if (!result.ok) return reply(`⚠️ ${result.error}`)

    const until = `<t:${result.expiresAt}:F>`
    const baseMsg = result.extended
      ? `♻️ Extended **${result.productName} — ${result.planLabel}** for <@${memberId}> until ${until}`
      : `✅ Gave **${result.productName} — ${result.planLabel}** to <@${memberId}> until ${until}`

    // Respond NOW, assign the role in the background, then edit the reply
    const response = json({
      type: 4,
      data: { content: `${baseMsg}\n_Role assignment in progress..._`, flags: 64 },
    })

    const finish = async () => {
      const role = await assignSubscriptionRole(env, memberId)
      const final = role.ok ? baseMsg : `⚠️ ${baseMsg}\nRole assignment failed: ${role.error}`
      try {
        await editOriginal(env, app, token, { content: final })
      } catch (e) {
        console.error('giveaccess followup edit failed:', e)
      }
    }
    if (ctx?.waitUntil) ctx.waitUntil(finish())
    else await finish()
    return response
  } catch (e) {
    console.error('giveaccess failed:', e)
    return reply('Something went wrong processing that.')
  }
}

// /grants — fast D1 query, direct ephemeral reply. No defer needed.
const handleGrants = async (env: Env, interaction: any) => {
  const guildId = interaction.guild_id
  const userId = interaction.member?.user?.id
  try {
    if (!guildId || !userId) return reply('This can only be used inside the server.')
    if (!(await isAdmin(env, guildId, userId))) {
      return reply('⛔ You need the admin role to do that.')
    }
    const view = await buildGrantsView(env, 0)
    return json({
      type: 4,
      data: { content: view.content, components: view.components, flags: 64 },
    })
  } catch (e) {
    console.error('/grants failed:', e)
    return reply('Something went wrong.')
  }
}

export async function onRequestPost({ request, env, ctx }: { request: Request; env: Env; ctx?: ExecutionContext }) {
  const signature = request.headers.get('x-signature-ed25519') || ''
  const timestamp = request.headers.get('x-signature-timestamp') || ''
  const rawBody = await request.text()

  if (!signature || !timestamp || !(await verifySignature(env, signature, timestamp, rawBody))) {
    console.warn('Interaction rejected: invalid/missing signature', {
      hasSignature: !!signature,
      hasTimestamp: !!timestamp,
      hasPublicKey: !!((env as any).DISCORD_PUBLIC_KEY || '').trim(),
    })
    return json({ error: 'Invalid request signature' }, 401)
  }

  let interaction: any
  try {
    interaction = JSON.parse(rawBody)
  } catch {
    return json({ error: 'Bad payload' }, 400)
  }

  const t0 = Date.now()
  console.log(`Interaction received: type=${interaction.type} name=${interaction.data?.name || '-'} custom_id=${interaction.data?.custom_id || '-'}`)

  try {
    let res: Response
    // PING
    if (interaction.type === 1) {
      res = json({ type: 1 })
    // Slash command autocomplete
    } else if (interaction.type === 4) {
      res = await handleAutocomplete(env, interaction)
    // APPLICATION_COMMAND
    } else if (interaction.type === 2) {
      const name = interaction.data?.name
      if (name === 'giveaccess') res = await handleGiveAccess(env, interaction, ctx)
      else if (name === 'grants') res = await handleGrants(env, interaction)
      else res = reply('Unknown command.')
    // MESSAGE_COMPONENT (buttons)
    } else if (interaction.type === 3) {
      res = await handleButton(env, interaction, request, ctx)
    } else {
      res = json({ error: 'Unhandled interaction type' }, 400)
    }
    console.log(`Interaction responded in ${Date.now() - t0}ms (type=${interaction.type} name=${interaction.data?.name || interaction.data?.custom_id || '-'})`)
    return res
  } catch (e) {
    console.error('Interaction error:', e)
    return reply('Something went wrong processing that.')
  }
}
