import type { Env } from '../../../types/env'
import { discordFetch, getDiscordSettings, getSetting, updateOrderStatus, createTicketForOrder, markOrderMessageVerified, markOrderMessageLicense, licensePendingButtons, getOrderItems, orderEmbed, postAudit } from './lib'
import { grantAccess, acceptOrderWithGrant, revokeGrant, buildGrantsView, setGrantDisabled, assignSubscriptionRole, cancelPaidOrder, endProductAccess } from './grants'
import { fulfillOrder, retryDelivery, processGiveAccessLicense } from '../license/fulfill'
import { buildLicenseCard, timeLeftBreakdown } from './licensecard'
import { listProductBackendSubs, revokeSelectedBackendSub } from '../license/revoke'
import { botFetch } from '../license/client'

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

// ---------- Consistent embed styling ----------
// Every plain-text bot response is wrapped in a SpoFex embed: color is
// derived from the leading status emoji, first line becomes the title
// (when the message has a body), footer + timestamp are automatic.
// Messages that already carry `embeds` pass through untouched.
const EMBED_COLORS = {
  success: 0x3ba55d,
  error: 0xed4245,
  warning: 0xfee75c,
  info: 0x5865f2,
  neutral: 0x1e1f22,
}

const embedKind = (content: string): keyof typeof EMBED_COLORS => {
  const c = content.trimStart()
  const cp = c.codePointAt(0) || 0
  if (/\bfailed\b|\berror\b/i.test(c.slice(0, 60))) return 'error'
  if (cp === 0x26d4 || cp === 0x274c) return 'error' // ⛔ ❌
  if (cp === 0x26a0 || cp === 0x1f6ab) return 'warning' // ⚠️ 🚫
  if (cp === 0x2705 || cp === 0x1f389 || cp === 0x1f381) return 'success' // ✅ 🎉 🎁
  if ([0x2139, 0x1f511, 0x1f4e8, 0x1f5a5, 0x1f512].includes(cp)) return 'info' // ℹ️🔑📨🖥️🔒
  return 'neutral'
}

// Discord mention markup — embed TITLES never render mentions (they'd show
// as raw "<@123>"), so a first line containing one must stay in the body.
const MENTION_RE = /<[@#][!&]?\d{5,25}>|@everyone|@here/

// content -> Discord embed object. Keeps ALL text (markdown preserved).
const asEmbed = (content: string): any => {
  const text = String(content || '').slice(0, 3900)
  const nl = text.indexOf('\n')
  const firstLine = nl === -1 ? text : text.slice(0, nl)
  const rest = nl === -1 ? '' : text.slice(nl + 1)
  const singleLine = !rest.trim()
  const titleSafe = !MENTION_RE.test(firstLine)
  return {
    title: singleLine || !titleSafe ? 'SpoFex' : firstLine.replace(/^[*_`#>\s]+|[*_`#>\s]+$/g, '').slice(0, 256) || 'SpoFex',
    description: singleLine || !titleSafe ? text : (rest.trim() || firstLine).slice(0, 3900),
    color: EMBED_COLORS[embedKind(text)],
    footer: { text: 'SpoFex' },
    timestamp: new Date().toISOString(),
  }
}

// Wrap a response/edit body: `content` strings become embeds; bodies that
// already use `embeds` (order cards etc.) are returned unchanged.
const withEmbeds = (body: any) => {
  if (!body || typeof body !== 'object') return body
  if (body.embeds || body.content == null) return body
  const { content, ...rest } = body
  return { ...rest, embeds: [asEmbed(content)] }
}

const reply = (content: string, ephemeral = true, extra: any = {}) => json({
  type: 4, // CHANNEL_MESSAGE_WITH_SOURCE
  data: withEmbeds({ content, flags: ephemeral ? 64 : undefined, ...extra }),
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
    body: JSON.stringify(withEmbeds(body)),
  })

// Ephemeral follow-up visible only to the user who clicked/ran the command
const followup = (env: Env, app: string, token: string, content: string) =>
  discordFetch(env, `/webhooks/${app}/${token}`, {
    method: 'POST',
    body: JSON.stringify(withEmbeds({ content, flags: 64 })),
  })

const safeFollowup = async (env: Env, app: string, token: string, content: string) => {
  try { await followup(env, app, token, content) } catch (e) { console.error('Followup failed:', e) }
}

const safeEditOriginal = async (env: Env, app: string, token: string, content: string) => {
  try { await editOriginal(env, app, token, withEmbeds({ content, components: [] })) } catch (e) { console.error('Edit original failed:', e) }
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

  // License Center panel button — ephemeral card for the clicking user only
  if (customId === 'my_license') {
    return handleMyLicense(env, interaction, true, ctx)
  }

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
          const actor = { id: userId, name: interaction.member?.user?.username || interaction.member?.user?.global_name || userId }
          const grantInfo: any = await env.DB.prepare('SELECT member_id, product_name, plan_label, disabled FROM grants WHERE id = ?').bind(Number(idStr)).first()
          if (customId.startsWith('grant_toggle:')) {
            if (!grantInfo) { await safeFollowup(env, app, token, '⚠️ Grant not found'); return }
            const toggleResult = await setGrantDisabled(env, Number(idStr), !grantInfo.disabled)
            if (!toggleResult.ok) {
              await safeFollowup(env, app, token, `⚠️ ${toggleResult.error || 'Toggle failed'}`)
              return
            }
            await postAudit(env, {
              action: grantInfo.disabled ? 'Grant reactivated' : 'Grant deactivated',
              actor: actor.name, actorId: userId, result: 'ok',
              fields: { Grant: `#${idStr}`, Customer: grantInfo.member_id, Product: grantInfo.product_name, Plan: grantInfo.plan_label },
            })
          } else {
            const revokeResult = await revokeGrant(env, Number(idStr), actor)
            if (!revokeResult.ok) {
              await safeFollowup(env, app, token, `⚠️ ${revokeResult.error || 'Revoke failed'}`)
              return
            }
            await postAudit(env, {
              action: 'Grant revoked',
              actor: actor.name, actorId: userId, result: 'ok',
              fields: { Grant: `#${idStr}`, Customer: grantInfo?.member_id, Product: grantInfo?.product_name, Plan: grantInfo?.plan_label },
            })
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

  // "Deliver License" inside a support ticket → confirm payment if needed,
  // then run license fulfillment (same pipeline as the Confirm License button)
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

        const actor = { id: userId, name: interaction.member?.user?.username || interaction.member?.user?.global_name || userId }

        // Step 1: payment must be confirmed first
        if (order.status === 'pending') {
          const origin = new URL(request.url).origin
          const result = await updateOrderStatus(env, orderId, 'paid', origin, { skipTicket: true, actor })
          if (!result.ok) { await safeEditOriginal(env, app, token, `⚠️ ${result.error || 'Failed'}`); return }
          await markOrderMessageVerified(env, orderId)
        } else if (order.status !== 'paid') {
          await editOriginal(env, app, token, {
            content: `ℹ️ Order **${order.short_id || orderId}** is **${order.status}** — cannot deliver a license.`,
            components: [{ type: 1, components: [{ type: 2, style: 4, label: '🔒 Close ticket', custom_id: 'ticket_close' }] }],
          })
          return
        }

        // Step 2: license fulfillment
        const fresh: any = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first()
        const f = await fulfillOrder(env, orderId, actor)
        await postAudit(env, {
          action: 'License fulfillment (ticket)',
          actor: actor.name, actorId: userId, customerId: fresh?.discord_member_id,
          result: !f.ok ? `failed: ${(f.errors || [f.error]).filter(Boolean).join('; ') || 'unknown'}`
            : f.grantsError ? `warning: grant mirror — ${f.grantsError}` : `ok (${f.licenseStatus})`,
          fields: {
            Order: fresh?.short_id || orderId,
            Customer: fresh?.discord || fresh?.discord_member_id,
            Fulfilled: f.fulfilled, Failed: f.failed,
            Grants: f.grantsError ? `warning: ${f.grantsError}` : 'synced',
          },
        })
        if (!f.ok && !f.fulfilled) {
          await editOriginal(env, app, token, {
            content: `⚠️ **Payment confirmed** for **${fresh?.short_id || orderId}**, but license fulfillment failed:\n\`\`\`\n${(f.errors || [f.error]).join('\n')}\n\`\`\`\nUse **Confirm License** on the order message to retry.`,
            components: [{ type: 1, components: [{ type: 2, style: 4, label: '🔒 Close ticket', custom_id: 'ticket_close' }] }],
          })
          return
        }

        await markOrderMessageLicense(env, orderId, f.licenseStatus || 'failed')
        const summary = f.licenseStatus === 'fulfilled'
          ? `✅ **License delivered** — order **${fresh?.short_id || orderId}**. Key sent to the customer via DM${f.failed ? ` (${f.failed} item(s) still pending)` : ''}.${f.grantsError ? `\n⚠️ Grant mirror warning: ${f.grantsError} — retry to resync.` : ''}`
          : `⚠️ **Partially delivered** — order **${fresh?.short_id || orderId}**: ${f.fulfilled} item(s) done, ${f.failed} failed.\n\`\`\`\n${(f.errors || []).join('\n')}\n\`\`\``
        await editOriginal(env, app, token, {
          content: summary,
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

  // "Confirm License" on a paid order → license backend fulfillment
  if (customId.startsWith('order_license:')) {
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
        if (order.status !== 'paid') {
          await safeEditOriginal(env, app, token, `ℹ️ Order is **${order.status}** — confirm payment first.`)
          return
        }
        if (!order.discord_verified_at || !order.discord_member_id) {
          await safeEditOriginal(env, app, token, '⚠️ Customer has not verified their Discord account (OAuth). They must click "Verify with Discord" before a license can be issued.')
          return
        }

        const actor = { id: userId, name: interaction.member?.user?.username || interaction.member?.user?.global_name || userId }
        const f = await fulfillOrder(env, orderId, actor)
        await markOrderMessageLicense(env, orderId, f.licenseStatus || 'failed')
        await postAudit(env, {
          action: 'License fulfillment',
          actor: actor.name, actorId: userId, customerId: order.discord_member_id,
          result: !f.ok ? `failed: ${(f.errors || [f.error]).filter(Boolean).join('; ') || 'unknown'}`
            : f.grantsError ? `warning: grant mirror — ${f.grantsError}` : `ok (${f.licenseStatus})`,
          fields: {
            Order: order.short_id || orderId,
            Customer: order.discord || order.discord_member_id,
            Fulfilled: f.fulfilled, Failed: f.failed,
            Grants: f.grantsError ? `warning: ${f.grantsError}` : 'synced',
          },
        })

        if (f.ok) {
          await safeEditOriginal(env, app, token, `✅ **License delivered** for order **${order.short_id || orderId}** — key sent to the customer via Discord DM.${f.grantsError ? `\n⚠️ Grant mirror warning: ${f.grantsError} — retry Confirm License to resync.` : ''}`)
        } else {
          await safeEditOriginal(env, app, token,
            `⚠️ Fulfillment ${f.licenseStatus === 'partial' ? 'partially completed' : 'failed'} for **${order.short_id || orderId}**:\n\`\`\`\n${(f.errors || [f.error]).filter(Boolean).join('\n')}\n\`\`\`\nThe button stays available — safe to retry.`)
        }
      } catch (e) {
        console.error('order_license failed:', e)
        await safeFollowup(env, app, token, `⚠️ ${e instanceof Error ? e.message : 'Failed'}`)
      }
    }
    if (ctx?.waitUntil) ctx.waitUntil(work()); else await work()
    return deferred
  }

  // "Resend key DM" — retry delivery for an already-fulfilled order
  if (customId.startsWith('order_redeliver:')) {
    const orderId = customId.split(':')[1]
    const deferred = json({ type: 5 })
    const work = async () => {
      try {
        if (!guildId || !userId || !(await isAdmin(env, guildId, userId))) {
          await safeFollowup(env, app, token, '⛔ You need the admin role to do that.')
          return
        }
        const actor = { id: userId, name: interaction.member?.user?.username || interaction.member?.user?.global_name || userId }
        const r = await retryDelivery(env, orderId)
        await postAudit(env, {
          action: 'License DM resent',
          actor: actor.name, actorId: userId,
          result: r.ok ? 'ok' : `failed: ${r.error || 'unknown'}`,
          fields: { Order: orderId },
        })
        if (r.ok) {
          await safeEditOriginal(env, app, token, `📨 License DM re-sent to the customer.`)
        } else {
          await safeEditOriginal(env, app, token, `⚠️ DM delivery failed: ${r.error || 'unknown error'} — customer can still view the key on their order page.`)
        }
      } catch (e) {
        console.error('order_redeliver failed:', e)
        await safeFollowup(env, app, token, `⚠️ ${e instanceof Error ? e.message : 'Failed'}`)
      }
    }
    if (ctx?.waitUntil) ctx.waitUntil(work()); else await work()
    return deferred
  }

  // "Cancel" on a verified order → ephemeral confirmation prompt
  if (customId.startsWith('order_cancel:') && !customId.startsWith('order_cancel_confirm') && !customId.startsWith('order_cancel_dismiss')) {
    const orderId = customId.split(':')[1]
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
          content: 'Cancel this order? This will **remove the access granted by it** and mark it Cancelled. Access from other orders is kept.',
          components: [{
            type: 1,
            components: [
              { type: 2, style: 4, label: 'Yes, cancel order', custom_id: `order_cancel_confirm:${orderId}` },
              { type: 2, style: 2, label: 'Keep order', custom_id: `order_cancel_dismiss:${orderId}` },
            ],
          }],
        })
      } catch (e) {
        console.error('order_cancel failed:', e)
        await safeEditOriginal(env, app, token, 'Something went wrong.')
      }
    }
    if (ctx?.waitUntil) ctx.waitUntil(work()); else await work()
    return deferred
  }

  if (customId.startsWith('order_cancel_dismiss:')) {
    const deferred = deferEphemeral()
    const work = async () => { await safeEditOriginal(env, app, token, 'Kept — order unchanged.') }
    if (ctx?.waitUntil) ctx.waitUntil(work()); else await work()
    return deferred
  }

  // Confirmed cancel → revoke this order's grants, release codes, mark cancelled
  if (customId.startsWith('order_cancel_confirm:')) {
    const orderId = customId.split(':')[1]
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
        const actor = { id: userId, name: interaction.member?.user?.username || interaction.member?.user?.global_name || userId }
        const result = await cancelPaidOrder(env, orderId, actor)
        if (!result.ok) {
          await safeEditOriginal(env, app, token, `⚠️ ${result.error || 'Failed'}`)
          return
        }
        if (result.already) {
          await safeEditOriginal(env, app, token, `ℹ️ Order was already **${result.status}** — nothing changed.`)
          return
        }
        await postAudit(env, {
          action: 'Order cancelled',
          actor: actor.name, actorId: userId,
          result: 'ok',
          fields: {
            Order: orderId,
            BackendRevoke: result.revokeStatus || 'n/a',
            RevokeError: result.revokeError || null,
          },
        })
        const revokeNote = result.revokeStatus && result.revokeStatus !== 'none' && result.revokeStatus !== 'succeeded'
          ? `\n⚠️ Backend revocation: **${result.revokeStatus}**${result.revokeError ? ` — ${result.revokeError}` : ''} — retry from the admin panel.`
          : ''
        await safeEditOriginal(env, app, token, `✅ Order cancelled — access from this order removed. The Discord role stays if another active order still needs it.${revokeNote}`)
      } catch (e) {
        console.error('order_cancel_confirm failed:', e)
        await safeEditOriginal(env, app, token, `⚠️ ${e instanceof Error ? e.message : 'Failed to cancel'}`)
      }
    }
    if (ctx?.waitUntil) ctx.waitUntil(work()); else await work()
    return deferred
  }

  // /removeaccess subscription picker (ephemeral select menu)
  if (customId.startsWith('ra_pick:')) {
    const deferred = deferEphemeral() // type 6 — edits the ephemeral picker message
    const work = async () => {
      try {
        if (!guildId || !userId) {
          await safeEditOriginal(env, app, token, 'This can only be used inside the server.')
          return
        }
        // Re-validate admin on EVERY component interaction — never trust
        // that the picker was only shown to an admin.
        if (!(await isAdmin(env, guildId, userId))) {
          await safeEditOriginal(env, app, token, '⛔ You need the admin role to do that.')
          return
        }
        const parts = customId.split(':')
        const memberId = parts[1]
        const productId = parts.slice(2).join(':')
        const picked = String(interaction.data?.values?.[0] || '')
        if (!memberId || !productId || !picked) {
          await safeEditOriginal(env, app, token, 'Invalid selection — run /removeaccess again.')
          return
        }
        const product: any = await env.DB.prepare('SELECT name FROM products WHERE id = ?').bind(productId).first()
        const productName = product?.name || productId

        // Revalidate the picked sub against LIVE backend state — stale or
        // already-revoked selections are rejected, never executed blindly.
        const list = await listProductBackendSubs(env, memberId, productId, productName)
        if (!list.ok) {
          await safeEditOriginal(env, app, token, `⚠️ Could not reach the license backend: ${list.error || 'unknown error'}`)
          return
        }
        const sub = (list.subs || []).find((s: any) => String(s?.id) === picked)
        if (!sub) {
          await safeEditOriginal(env, app, token,
            '⚠️ That subscription is no longer removable (already revoked or changed). Run /removeaccess again for the current list.')
          return
        }
        await editOriginal(env, app, token, withEmbeds({
          content: `Confirm removal for <@${memberId}>:\n**${productName} — ${sub.typeName || 'Subscription'}**\nStatus: **${raSubStatus(sub)}** · ${raSubWhen(sub)}\nOnly this subscription is revoked — other products and subscriptions are untouched.`,
          components: raConfirmComponents(memberId, productId, String(sub.id)),
        }))
      } catch (e) {
        console.error('ra_pick failed:', e)
        await safeEditOriginal(env, app, token, `⚠️ ${e instanceof Error ? e.message : 'Failed'}`)
      }
    }
    if (ctx?.waitUntil) ctx.waitUntil(work()); else await work()
    return deferred
  }

  // /removeaccess confirmation button (lives on the ephemeral reply)
  if (customId.startsWith('ra_confirm:')) {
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
        // ra_confirm:{memberId}:{productId}:{subId?} — subId empty means
        // "resolve at click time" (legacy buttons + D1-only cleanup).
        const parts = customId.split(':')
        const memberId = parts[1]
        const productId = parts[2]
        const subId = parts.slice(3).join(':') || null
        const actor = { id: userId, name: interaction.member?.user?.username || interaction.member?.user?.global_name || userId }
        const product: any = await env.DB.prepare('SELECT name FROM products WHERE id = ?').bind(productId).first()
        const productName = product?.name || productId

        let result: any
        if (subId) {
          // Specific subscription selected — revoke exactly that one.
          result = await revokeSelectedBackendSub(env, { memberId, productId, productName, subId, actor })
        } else {
          // No sub chosen: re-resolve live state. >1 subs -> make the admin
          // pick (never bulk-revoke); 1 -> revoke it; 0 -> D1 grant cleanup.
          const list = await listProductBackendSubs(env, memberId, productId, productName)
          if (!list.ok) {
            // Backend unreachable at click time — fall back to the
            // whole-product path which reports backend failure honestly.
            result = await endProductAccess(env, memberId, productId, actor)
          } else {
          const subs: any[] = list.subs || []
          if (subs.length > 1) {
            await editOriginal(env, app, token, withEmbeds({
              content: `<@${memberId}> has **${subs.length}** subscriptions for **${productName}**. Select exactly which one to remove — nothing else will be touched.`,
              components: raPickerComponents(memberId, productId, subs),
            }))
            return
          }
          if (subs.length === 1) {
            result = await revokeSelectedBackendSub(env, { memberId, productId, productName, subId: String(subs[0].id), actor })
          } else {
            result = await endProductAccess(env, memberId, productId, actor)
          }
          }
        }

        await postAudit(env, {
          action: 'Access removed (/removeaccess)',
          actor: actor.name, actorId: userId, customerId: memberId,
          result: result?.revoked ? 'ok'
            : result?.ok === false ? `failed: ${result.error || 'unknown'}`
            : result?.ok && result?.skipped ? 'fallback: no license mapping'
            : typeof result?.count === 'number' ? (result.ok ? `ok (${result.count} grant(s))` : `failed: ${result.backend?.error || 'unknown'}`)
            : 'unexpected result',
          fields: {
            Customer: memberId, Product: productName,
            Subscription: subId || '(resolved)',
            TypeName: result?.typeName || null,
          },
        })

        if (result?.revoked) {
          const extra = result.grantsRevoked
            ? `\nAlso removed **${result.grantsRevoked}** D1 grant record(s).`
            : result.remainingLive
              ? `\nℹ️ ${result.remainingLive} other subscription(s) for this product remain active.`
              : ''
          await safeEditOriginal(env, app, token,
            `✅ Backend confirmed revocation of **${result.typeName || 'subscription'}** for <@${memberId}>.${extra}\nThe role now reflects remaining access.`)
          return
        }
        if (result?.ok === false) {
          await safeEditOriginal(env, app, token,
            `⚠️ ${result.error || 'Revocation failed'}${result.wrongTarget ? ' — a different subscription may have been affected; check the backend manually.' : ''}`)
          return
        }
        // Product has no license mapping — fall back to D1 grant cleanup.
        if (result?.ok && result?.skipped) {
          result = await endProductAccess(env, memberId, productId, actor)
        }
        // Legacy whole-product path result (endProductAccess shape).
        if (result && typeof result.count === 'number') {
          if (!result.ok) {
            // Backend revoke failed/blocked — D1 grants and role were left
            // untouched on purpose so state stays consistent.
            const b = result.backend || {}
            await safeEditOriginal(env, app, token,
              `⚠️ Access was NOT removed — backend revocation failed: ${b.error || 'unknown'}.${b.shared ? '' : ' D1 grants and the role were left unchanged; resolve the backend issue and try again.'}`)
            return
          }
          const b = result.backend || {}
          const backendNote = b.skipped
            ? ''
            : b.ok && b.revoked != null
              ? `\nBackend: ✅ revoked ${b.revoked} subscription(s)${b.note ? ` (${b.note})` : ''}`
              : `\n⚠️ Backend: ${b.error || 'revocation incomplete'}`
          await safeEditOriginal(env, app, token,
            `✅ Removed **${result.count}** D1 grant(s) and backend access for <@${memberId}>.${backendNote}\nThe role now reflects remaining grants + backend state.`)
          return
        }
        await safeEditOriginal(env, app, token, '⚠️ Unexpected result — check the backend manually.')
      } catch (e) {
        console.error('ra_confirm failed:', e)
        await safeEditOriginal(env, app, token, `⚠️ ${e instanceof Error ? e.message : 'Failed'}`)
      }
    }
    if (ctx?.waitUntil) ctx.waitUntil(work()); else await work()
    return deferred
  }

  if (customId.startsWith('ra_dismiss:')) {
    const deferred = deferEphemeral()
    const work = async () => { await safeEditOriginal(env, app, token, 'Cancelled — access unchanged.') }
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

      const actor = { id: userId, name: interaction.member?.user?.username || interaction.member?.user?.global_name || userId }
      const status = action === 'accept' ? 'paid' : 'cancelled'
      const origin = new URL(request.url).origin
      const result = status === 'paid'
        ? await acceptOrderWithGrant(env, orderId, origin, { actor })
        : await updateOrderStatus(env, orderId, status, origin, { actor })

      const audOrder: any = await env.DB.prepare(
        `SELECT o.short_id, o.discord_member_id, o.discord, p.name AS product_name, pl.label AS plan_label
         FROM orders o JOIN products p ON o.product_id = p.id JOIN plans pl ON o.plan_id = pl.id WHERE o.id = ?`
      ).bind(orderId).first().catch(() => null)
      await postAudit(env, {
        action: action === 'accept' ? 'Order payment approved' : 'Order rejected',
        actor: actor.name, actorId: userId, customerId: audOrder?.discord_member_id,
        result: !result.ok ? `failed: ${result.error || 'unknown'}` : result.already ? `already ${result.status}` : 'ok',
        fields: {
          Order: audOrder?.short_id || orderId,
          Customer: audOrder?.discord || audOrder?.discord_member_id,
          Product: audOrder?.product_name, Plan: audOrder?.plan_label,
        },
      })

      if (!result.ok) {
        await safeEditOriginal(env, app, token, `⚠️ ${result.error || 'Failed'}`)
      } else if (result.already) {
        await safeEditOriginal(env, app, token, `ℹ️ Order was already **${result.status}**.`)
      } else {
        // Rebuild the order embed + action buttons on the same message
        const full: any = await env.DB.prepare(
          `SELECT o.*, p.name as product_name, pl.label as plan_label
           FROM orders o JOIN products p ON o.product_id = p.id JOIN plans pl ON o.plan_id = pl.id
           WHERE o.id = ?`
        ).bind(orderId).first()
        const items = await getOrderItems(env, orderId)
        const who = actor.name ? ` — confirmed by ${actor.name}` : ''
        const embedStatus = status === 'paid' ? `✅ Paid${who}` : `❌ Cancelled${who}`
        const components = status === 'paid'
          ? licensePendingButtons(orderId)
          : [{
              type: 1,
              components: [{ type: 2, style: 4, label: '❌ Cancelled', custom_id: 'noop', disabled: true }],
            }]
        if (full) {
          await editOriginal(env, app, token, {
            embeds: [orderEmbed(full, { status: embedStatus, items: items || undefined })],
            components,
          })
        } else {
          const label = status === 'paid' ? `✅ Accepted — order paid${who}` : `❌ Rejected — order cancelled${who}`
          await safeEditOriginal(env, app, token, label)
        }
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

// Autocomplete for slash command options — searches D1 live
const handleAutocomplete = async (env: Env, interaction: any) => {
  const name = interaction.data?.name
  const focused = interaction.data?.options?.find((o: any) => o.focused)

  // /removeaccess product → product names
  if (name === 'removeaccess' && focused?.name === 'product') {
    const query = `%${(focused.value || '').toLowerCase()}%`
    const rows = await env.DB.prepare(
      `SELECT id, name FROM products WHERE visible = 1 AND LOWER(name) LIKE ? ORDER BY name LIMIT 25`
    ).bind(query).all<any>()
    return json({
      type: 8,
      data: { choices: rows.results.map((r: any) => ({ name: r.name.slice(0, 100), value: r.id })) },
    })
  }

  // /giveaccess plan → product + plan names
  if (name !== 'giveaccess' || focused?.name !== 'plan') {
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
    const actorName = interaction.member?.user?.username || interaction.member?.user?.global_name || userId
    const result = await grantAccess(env, { memberId, memberName, planId, amount, unit, skipRole: true, actorId: userId, actorName })
    if (!result.ok) return reply(`⚠️ ${result.error}`)

    const until = `<t:${result.expiresAt}:F>`
    const baseMsg = result.extended
      ? `♻️ Extended **${result.productName} — ${result.planLabel}** for <@${memberId}> until ${until}`
      : `✅ Gave **${result.productName} — ${result.planLabel}** to <@${memberId}> until ${until}`

    // Respond NOW, assign the role + license backend grant in the
    // background, then edit the reply with the full outcome.
    const response = json({
      type: 4,
      data: withEmbeds({ content: `${baseMsg}\n_Role + license processing..._`, flags: 64 }),
    })

    const finish = async () => {
      const role = await assignSubscriptionRole(env, memberId)
      const lines = [role.ok ? baseMsg : `⚠️ ${baseMsg}\nRole assignment failed: ${role.error}`]
      let licSummary = 'pending'

      // License backend grant — same purchase pipeline as orders. The D1
      // grant row tracks license_status/externalId so retries dedupe.
      if (result.grantId) {
        try {
          const lic = await processGiveAccessLicense(env, {
            grantId: Number(result.grantId),
            memberId,
            memberName,
            productName: result.productName,
            planLabel: result.planLabel,
            planId,
            expiresAt: Number(result.expiresAt),
            productId: (result as any).productId ?? null,
          })
          if (lic.skipped) {
            licSummary = 'skipped: license backend not configured'
            lines.push(`⚠️ License backend not configured — Discord access granted, no license key issued.`)
          } else if (lic.already) {
            licSummary = `already processed (${lic.licenseStatus})`
            lines.push(`License: ${lic.ok ? '✅ already processed' : `⚠️ previous attempt ${lic.licenseStatus}`} (${lic.externalId})`)
          } else if (lic.ok) {
            licSummary = `granted (${lic.duplicate ? 'existing key replay deduped' : lic.key ? 'new key' : 'existing key'})`
            const keyNote = lic.key ? 'new key issued' : lic.duplicate ? 'existing key (replay deduped)' : 'existing key reused'
            lines.push(`License: ✅ granted — ${keyNote}`)
            if (lic.dmOk) lines.push(`DM: ✅ sent to <@${memberId}>`)
            else lines.push(`DM: ⚠️ failed (${lic.dmError || 'unknown'}) — user may have DMs closed; grant is unaffected`)
          } else {
            licSummary = `failed: ${lic.error}`
            lines.push(`License: ❌ failed — ${lic.error}`)
          }
        } catch (e) {
          licSummary = `error: ${e instanceof Error ? e.message : e}`
          console.error('giveaccess license step failed:', e)
          lines.push(`License: ❌ unexpected error — ${e instanceof Error ? e.message : e}`)
        }
      } else {
        licSummary = 'skipped: grant row id unavailable'
        lines.push('⚠️ License step skipped — grant row id unavailable')
      }

      await postAudit(env, {
        action: result.extended ? 'Access extended (/giveaccess)' : 'Access granted (/giveaccess)',
        actor: actorName, actorId: userId, customerId: memberId,
        result: !role.ok ? `role failed: ${role.error}`
          : /^(failed|error)/.test(licSummary) ? `warning: license step ${licSummary}` : 'ok',
        fields: {
          Customer: memberId, CustomerName: memberName,
          Product: result.productName, Plan: result.planLabel,
          Expires: `<t:${result.expiresAt}:F>`,
          License: licSummary,
        },
      })

      try {
        await editOriginal(env, app, token, { content: lines.join('\n') })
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

// /checkaccess — member's subscriptions grouped Active / Revoked / Ended.
// Long lists are split across follow-up messages to stay under Discord's
// 2000-char limit.
const handleCheckAccess = async (env: Env, interaction: any) => {
  const guildId = interaction.guild_id
  const userId = interaction.member?.user?.id
  try {
    if (!guildId || !userId) return reply('This can only be used inside the server.')
    if (!(await isAdmin(env, guildId, userId))) {
      return reply('⛔ You need the admin role to do that.')
    }

    const opts = interaction.data?.options || []
    const userOpt = opts.find((o: any) => o.name === 'user')
    const memberId = userOpt?.user?.id || userOpt?.value
    const memberName = userOpt?.user?.username || userOpt?.user?.global_name
    if (!memberId) return reply('Missing user.')

    const rows = await env.DB.prepare(
      `SELECT g.*, COALESCE(g.product_name, p.name) AS rp, COALESCE(g.plan_label, pl.label) AS rpl
       FROM grants g
       LEFT JOIN plans pl ON g.plan_id = pl.id
       LEFT JOIN products p ON g.product_id = p.id
       WHERE g.member_id = ?
       ORDER BY g.expires_at DESC LIMIT 100`
    ).bind(memberId).all<any>()

    const now = Math.floor(Date.now() / 1000)
    if (!rows.results.length) {
      return reply(`ℹ️ No subscriptions found for <@${memberId}>.`)
    }

    const expiryText = (g: any) =>
      g.expires_at >= 4102444800 ? 'Never expires' : `<t:${g.expires_at}:F> (<t:${g.expires_at}:R>)`

    const fmt = (g: any) => {
      const name = `**${g.rp || g.product_id || '?'} — ${g.rpl || g.plan_id}**`
      if (g.revoked) {
        const when = g.removed_at ? ` · removed <t:${g.removed_at}:R> by ${g.removed_by || 'system'}` : ` · ended ${expiryText(g)}`
        return `• ${name}${when}`
      }
      if (g.disabled) {
        return `• ${name} · inactive · expires ${expiryText(g)}`
      }
      if (g.expires_at > now) {
        const left = g.expires_at >= 4102444800 ? '' : ` · ⏱ ${timeLeftBreakdown(g.expires_at)} left`
        return `• ${name} · expires ${expiryText(g)}${left}`
      }
      return `• ${name} · ended ${expiryText(g)}`
    }

    // Three sections: Active (incl. inactive-but-unexpired), Revoked, Ended.
    const buckets: Record<string, any[]> = {
      Active: rows.results.filter((g: any) => !g.revoked && g.expires_at > now),
      Revoked: rows.results.filter((g: any) => !!g.revoked),
      Ended: rows.results.filter((g: any) => !g.revoked && g.expires_at <= now),
    }

    const sections = (['Active', 'Revoked', 'Ended'] as const)
      .filter(k => buckets[k].length)
      .map(k => `**${k}**\n${buckets[k].map(fmt).join('\n')}`)

    const header = `**Subscriptions for <@${memberId}>${memberName ? ` (${memberName})` : ''}**\n\n`
    const body = sections.join('\n\n')

    // Split into <=1900-char messages; first goes in the type-4 response,
    // the rest as ephemeral follow-ups.
    const chunks: string[] = []
    let cur = header
    for (const line of body.split('\n')) {
      if ((cur + '\n' + line).length > 1900) { chunks.push(cur); cur = line }
      else cur += '\n' + line
    }
    chunks.push(cur)

    const res = json({ type: 4, data: withEmbeds({ content: chunks[0].slice(0, 2000), flags: 64 }) })
    if (chunks.length > 1) {
      const app = whAppId(interaction, env)
      const token = interaction.token
      for (const extra of chunks.slice(1)) {
        try { await followup(env, app, token, extra.slice(0, 2000)) } catch (e) { console.error('checkaccess followup failed:', e) }
      }
    }
    return res
  } catch (e) {
    console.error('/checkaccess failed:', e)
    return reply('Something went wrong.')
  }
}

// ---------- /removeaccess: per-subscription selection ----------
// Select-menu labels are PLAIN TEXT — no markdown/timestamps render there,
// so option text uses readable dates, never <@id> or <t:..> markup.
const RA_SUB_STATUS: Record<string, string> = {
  active: 'Active',
  pending: 'Pending (never activated)',
  expired: 'Expired',
}
const raSubStatus = (s: any) => RA_SUB_STATUS[String(s?.status || '')] || String(s?.status || 'unknown')
const raSubWhen = (s: any) =>
  s?.lifetime ? 'lifetime' : s?.expiresAt ? `ends ${new Date(s.expiresAt).toISOString().slice(0, 10)}` : 'no expiry'

const raPickerComponents = (memberId: string, productId: string, subs: any[]) => [{
  type: 1,
  components: [{
    type: 3,
    custom_id: `ra_pick:${memberId}:${productId}`,
    placeholder: 'Select the subscription to remove',
    min_values: 1,
    max_values: 1,
    options: subs.slice(0, 25).map((s: any) => ({
      label: `${String(s?.typeName || 'Subscription').slice(0, 40)} — ${raSubStatus(s)}`.slice(0, 100),
      description: `${raSubWhen(s)} • id …${String(s?.id || '').slice(-6)}`.slice(0, 100),
      value: String(s?.id || '').slice(0, 100),
    })),
  }],
}]

const raConfirmComponents = (memberId: string, productId: string, subId: string | null) => [{
  type: 1,
  components: [
    { type: 2, style: 4, label: 'Yes, remove access', custom_id: `ra_confirm:${memberId}:${productId}:${subId || ''}` },
    { type: 2, style: 2, label: 'Cancel', custom_id: `ra_dismiss:${memberId}:${productId}` },
  ],
}]

// /removeaccess — pick the exact subscription, confirm, then revoke it
// in the backend. Active AND pending subs are removable; selection is
// always ephemeral + admin-revalidated at every step.
const handleRemoveAccess = async (env: Env, interaction: any) => {
  const guildId = interaction.guild_id
  const userId = interaction.member?.user?.id
  try {
    if (!guildId || !userId) return reply('This can only be used inside the server.')
    if (!(await isAdmin(env, guildId, userId))) {
      return reply('⛔ You need the admin role to do that.')
    }

    const opts = interaction.data?.options || []
    const userOpt = opts.find((o: any) => o.name === 'user')
    const productOpt = opts.find((o: any) => o.name === 'product')
    const memberId = userOpt?.user?.id || userOpt?.value
    const productId = productOpt?.value
    if (!memberId || !productId) return reply('Missing user or product.')

    const product: any = await env.DB.prepare('SELECT name FROM products WHERE id = ?').bind(productId).first()
    const productName = product?.name || productId
    const count: any = await env.DB.prepare(
      'SELECT COUNT(*) as c FROM grants WHERE member_id = ? AND product_id = ? AND revoked = 0'
    ).bind(memberId, productId).first()

    // Removable backend subscriptions (active + pending + expired,
    // never revoked) — the backend is the access source of truth.
    const list = await listProductBackendSubs(env, memberId, productId, productName)
    if (!list.ok) {
      // Backend unreachable — still allow D1 grant cleanup, but say so.
      if (count?.c > 0) {
        return json({
          type: 4,
          data: withEmbeds({
            content: `⚠️ License backend unreachable (${list.error || 'unknown error'}). You can still remove **${count.c}** D1 grant record(s) for <@${memberId}>'s **${productName}** — backend subscriptions (if any) will NOT be revoked.`,
            flags: 64,
            components: raConfirmComponents(memberId, productId, null),
          }),
        })
      }
      return reply(`⚠️ Could not reach the license backend: ${list.error || 'unknown error'}`)
    }
    const subs: any[] = list.subs || []

    if (!subs.length && !(count?.c > 0)) {
      return reply(`ℹ️ <@${memberId}> has no subscriptions for **${productName}**.`)
    }

    // No backend subs but D1 grant records exist → D1-only cleanup confirm.
    if (!subs.length) {
      return json({
        type: 4,
        data: withEmbeds({
          content: `Remove <@${memberId}>'s access to **${productName}**? No live backend subscription exists — this removes **${count.c}** D1 grant record(s) only.`,
          flags: 64,
          components: raConfirmComponents(memberId, productId, null),
        }),
      })
    }

    // Exactly one candidate → straight to confirmation.
    if (subs.length === 1) {
      const s = subs[0]
      const status = raSubStatus(s)
      const when = raSubWhen(s)
      return json({
        type: 4,
        data: withEmbeds({
          content: `Remove <@${memberId}>'s **${productName} — ${s.typeName || 'Subscription'}** subscription?\nStatus: **${status}** · ${when}\nOnly this subscription is revoked — other products and subscriptions are untouched.`,
          flags: 64,
          components: raConfirmComponents(memberId, productId, String(s.id)),
        }),
      })
    }

    // Multiple candidates → ephemeral select menu; the admin picks exactly
    // which subscription to remove.
    return json({
      type: 4,
      data: withEmbeds({
        content: `<@${memberId}> has **${subs.length}** subscriptions for **${productName}**. Select exactly which one to remove — nothing else will be touched.`,
        flags: 64,
        components: raPickerComponents(memberId, productId, subs),
      }),
    })
  } catch (e) {
    console.error('/removeaccess failed:', e)
    return reply('Something went wrong.')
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
      data: withEmbeds({ content: view.content, components: view.components, flags: 64 }),
    })
  } catch (e) {
    console.error('/grants failed:', e)
    return reply('Something went wrong.')
  }
}

// /key, /status, my_license button — the requesting user's own license card.
// Always ephemeral; discordId comes from the verified interaction, never input.
// The card needs several backend calls (customer → key status → reveal), which
// can exceed Discord's ~3s interaction window — so we defer (type 5, ephemeral)
// and deliver the card as an ephemeral followup via the interaction webhook.
// No channel message is ever posted for this flow.
const handleMyLicense = async (env: Env, interaction: any, includeKey: boolean, ctx?: ExecutionContext) => {
  const userId = interaction.member?.user?.id || interaction.user?.id
  if (!userId) return reply('Could not identify your Discord account.')
  const app = whAppId(interaction, env)
  const token = interaction.token
  const deferred = json({ type: 5, data: { flags: 64 } })
  const work = async () => {
    try {
      const card = await buildLicenseCard(env, userId, { includeKey })
      await followup(env, app, token, card.content.slice(0, 1900))
    } catch (e) {
      console.error('license card failed:', e)
      await safeFollowup(env, app, token, '⚠️ Could not load your license right now — try again later.')
    }
  }
  if (ctx?.waitUntil) ctx.waitUntil(work()); else await work()
  return deferred
}

// ---------- /setupdate release announcement ----------
// After the backend publishes the signed launcher release, a polished embed
// is posted to the configured release channel (settings.release_channel_id,
// falling back to the orders channel — same chain the retired command used).
// If the Discord post fails AFTER a successful publish, the announcement
// payload is stored in settings.pending_release_announce so
// /setupdate retry_announcement:true can resend it WITHOUT republishing.

const PENDING_ANNOUNCE_KEY = 'pending_release_announce'

interface ReleaseAnnouncement {
  version: string
  filename: string
  url: string
  sha256: string
  mandatory: boolean
  publishedAt: string
}

const buildReleaseAnnouncement = (r: ReleaseAnnouncement) => {
  const ts = Math.floor(new Date(r.publishedAt || Date.now()).getTime() / 1000)
  const label = `Download ${r.filename || `SpoFex Launcher v${r.version}`}`.slice(0, 80)
  return {
    embeds: [{
      title: '🚀 SpoFex Launcher Update',
      description: `A new version of the SpoFex Launcher is available.\n[${label}](${r.url})`,
      color: 0x8b5cf6,
      fields: [
        { name: 'Version', value: `\`${r.version}\``, inline: true },
        { name: 'Update Type', value: r.mandatory ? '⚠️ Mandatory' : 'Optional', inline: true },
        { name: 'Published', value: `<t:${ts}:F>`, inline: true },
        { name: 'SHA-256', value: `\`\`\`\n${r.sha256}\n\`\`\``, inline: false },
      ],
      footer: { text: 'SpoFex Store • spofex.shop' },
      timestamp: new Date(ts * 1000).toISOString(),
    }],
    components: [{
      type: 1,
      components: [{ type: 2, style: 5, label, url: r.url }],
    }],
    allowed_mentions: { parse: [] },
  }
}

const postReleaseAnnouncement = async (env: Env, r: ReleaseAnnouncement) => {
  const channelId = ((await getSetting(env, 'release_channel_id')) || (await getDiscordSettings(env)).ordersChannelId || '').trim()
  if (!channelId) return { ok: false as const, error: 'no release channel configured (release_channel_id / orders channel)' }
  try {
    await discordFetch(env, `/channels/${channelId}/messages`, {
      method: 'POST',
      body: JSON.stringify(buildReleaseAnnouncement(r)),
    })
    return { ok: true as const, channelId }
  } catch (e) {
    return { ok: false as const, error: String(e instanceof Error ? e.message : e).slice(0, 300) }
  }
}

const savePendingAnnouncement = (env: Env, r: ReleaseAnnouncement) =>
  env.DB.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, unixepoch())')
    .bind(PENDING_ANNOUNCE_KEY, JSON.stringify(r)).run()

const clearPendingAnnouncement = (env: Env) =>
  env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(PENDING_ANNOUNCE_KEY).run()

const loadPendingAnnouncement = async (env: Env): Promise<ReleaseAnnouncement | null> => {
  const row: any = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(PENDING_ANNOUNCE_KEY).first()
  try { return row?.value ? JSON.parse(row.value) : null } catch { return null }
}

// /setupdate — admin-only LAUNCHER release publisher. Takes the details
// typed in the command and publishes immediately to the secure signed-
// release backend (POST /api/v1/bot/releases/publish — server-side
// validation + RSA signing), then posts the update announcement to the
// configured release channel. retry_announcement:true resends a failed
// announcement without republishing. Executor/spoofer untouched.
const handleSetUpdate = async (env: Env, interaction: any, ctx?: ExecutionContext) => {
  const app = whAppId(interaction, env)
  const token = interaction.token
  const guildId = interaction.guild_id
  const userId = interaction.member?.user?.id

  const deferred = json({ type: 5, data: { flags: 64 } })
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

      const opts = interaction.data?.options || []
      const get = (n: string) => opts.find((o: any) => o.name === n)?.value
      const actorName = interaction.member?.user?.username || interaction.member?.user?.global_name || userId

      // ---- Retry path: resend the stored announcement, never republish ----
      if (get('retry_announcement')) {
        const pending = await loadPendingAnnouncement(env)
        if (!pending) {
          await safeEditOriginal(env, app, token, '⚠️ No failed announcement to retry — nothing is pending.')
          return
        }
        const ann = await postReleaseAnnouncement(env, pending)
        if (!ann.ok) {
          await postAudit(env, {
            action: '/setupdate announcement retry failed', actor: actorName, actorId: userId,
            result: `failed: ${ann.error}`, fields: { Version: pending.version, Target: 'launcher' },
          })
          await safeEditOriginal(env, app, token,
            `❌ **Announcement retry failed** — ${ann.error}\nThe release stays published; the announcement is still queued. Fix the channel/bot access and retry again.`)
          return
        }
        await clearPendingAnnouncement(env)
        await postAudit(env, {
          action: '/setupdate announcement resent', actor: actorName, actorId: userId,
          result: 'ok', fields: { Version: pending.version, Target: 'launcher', Channel: `<#${ann.channelId}>` },
        })
        await safeEditOriginal(env, app, token,
          `📢 **Announcement resent** for Launcher v${pending.version} → <#${ann.channelId}>`)
        return
      }

      const version = String(get('version') || '').trim()
      const filename = String(get('filename') || '').trim().replace(/[\r\n`]/g, '').slice(0, 200)
      const url = String(get('url') || '').trim()
      const sha256 = String(get('sha256') || '').trim().toLowerCase()
      const required = !!get('required')

      if (!version) {
        await safeEditOriginal(env, app, token, '⚠️ `version` is required (e.g. `1.2.0`).')
        return
      }
      if (!/^[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.-]+)?$/.test(version)) {
        await safeEditOriginal(env, app, token, '⚠️ Version must look like `1.2.0`.')
        return
      }
      if (!url) {
        await safeEditOriginal(env, app, token, '⚠️ `url` is required (HTTPS download URL).')
        return
      }
      let parsed: URL | null = null
      try { parsed = new URL(url) } catch { /* invalid */ }
      if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password || url.length > 500) {
        await safeEditOriginal(env, app, token, '⚠️ Download URL must be a valid HTTPS URL.')
        return
      }
      if (!sha256) {
        await safeEditOriginal(env, app, token, '⚠️ `sha256` is required (64-char hex of the file).')
        return
      }
      if (!/^[a-f0-9]{64}$/.test(sha256)) {
        await safeEditOriginal(env, app, token, '⚠️ sha256 must be the 64-char hex hash of the file (PowerShell: `Get-FileHash .\\file.exe -Algorithm SHA256`).')
        return
      }

      const res = await botFetch(env, '/bot/releases/publish', {
        method: 'POST',
        body: JSON.stringify({
          version, url, sha256,
          filename: filename || undefined,
          mandatory: required,
        }),
      })

      if (!res.ok) {
        const detail = res.json?.error || res.raw || `HTTP ${res.status}`
        await postAudit(env, {
          action: '/setupdate publish failed', actor: actorName, actorId: userId,
          result: `failed: ${String(detail).slice(0, 200)}`,
          fields: { Version: version, Target: 'launcher' },
        })
        await safeEditOriginal(env, app, token,
          `❌ **Release publish failed** — ${String(detail).slice(0, 300)}`)
        return
      }

      const signed = res.json?.release?.signed
      await postAudit(env, {
        action: '/setupdate launcher release published', actor: actorName, actorId: userId,
        result: 'ok',
        fields: {
          Version: version, Target: 'launcher',
          Signed: signed ? 'yes' : 'no (signing key not configured)',
          Mandatory: required ? 'yes' : 'no',
        },
      })

      // ---- Discord announcement (release is already published) ----
      const announcement: ReleaseAnnouncement = {
        version,
        filename,
        url,
        sha256,
        mandatory: required,
        publishedAt: res.json?.release?.publishedAt || new Date().toISOString(),
      }
      const ann = await postReleaseAnnouncement(env, announcement)

      if (!ann.ok) {
        await savePendingAnnouncement(env, announcement)
        await postAudit(env, {
          action: '/setupdate announcement failed', actor: actorName, actorId: userId,
          result: `failed: ${ann.error}`, fields: { Version: version, Target: 'launcher' },
        })
        await safeEditOriginal(env, app, token,
          `🚀 **Launcher v${version} published** ✅ — but the Discord announcement failed: ${ann.error}\n` +
          `The release is live; the announcement is queued. Re-run \`/setupdate\` with **retry_announcement** enabled to resend it — the release will NOT be published twice.`)
        return
      }

      await clearPendingAnnouncement(env)
      await safeEditOriginal(env, app, token,
        `🚀 **Launcher update published — v${version}**\n` +
        `📢 Announcement posted → <#${ann.channelId}>\n` +
        `Signature: ${signed ? '✅ signed' : '⚠️ unsigned (backend signing key not configured)'}` +
        (required ? '\n⚠️ Marked as **required** — users must update before continuing.' : ''))
    } catch (e) {
      console.error('/setupdate failed:', e)
      await safeEditOriginal(env, app, token, `⚠️ ${e instanceof Error ? e.message : 'Failed to publish release'}`)
    }
  }
  if (ctx?.waitUntil) ctx.waitUntil(work()); else await work()
  return deferred
}

// /lookup — admin-only view of ANOTHER member's license. Admins see the
// full plaintext key + Discord ID; customer-facing paths never do.
const handleLookup = async (env: Env, interaction: any) => {
  const guildId = interaction.guild_id
  const userId = interaction.member?.user?.id
  try {
    if (!guildId || !userId) return reply('This can only be used inside the server.')
    if (!(await isAdmin(env, guildId, userId))) {
      return reply('⛔ You need the admin role to do that.')
    }
    const userOpt = (interaction.data?.options || []).find((o: any) => o.name === 'user')
    const memberId = userOpt?.user?.id || userOpt?.value
    if (!memberId) return reply('Missing user.')
    // Admin-only command — the full plaintext key IS revealed here (never
    // for customer-facing paths, which keep includeKey=false).
    const card = await buildLicenseCard(env, memberId, { includeKey: true, label: `Lookup: <@${memberId}>` })
    return json({ type: 4, data: withEmbeds({ content: card.content.slice(0, 2000), flags: 64 }) })
  } catch (e) {
    console.error('/lookup failed:', e)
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
      else if (name === 'checkaccess') res = await handleCheckAccess(env, interaction)
      else if (name === 'removeaccess') res = await handleRemoveAccess(env, interaction)
      else if (name === 'lookup') res = await handleLookup(env, interaction)
      else if (name === 'setupdate') res = await handleSetUpdate(env, interaction, ctx)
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
