import type { Env } from '../../../types/env'

const API = 'https://discord.com/api/v10'

export const discordFetch = async (env: Env, path: string, init?: RequestInit) => {
  const token = ((env as any).DISCORD_BOT_TOKEN || '').trim()
  if (!token) throw new Error('DISCORD_BOT_TOKEN not configured')
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      'authorization': `Bot ${token}`,
      'content-type': 'application/json',
      ...(init?.headers || {}),
    },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Discord API ${res.status}: ${text.slice(0, 200)}`)
  }
  return res.status === 204 ? null : res.json()
}

// ---------- Audit log ----------
// Posts admin/security events to the dedicated audit channel
// (settings.discord_audit_channel_id) as professional embeds.
// Best-effort: never throws, never includes secrets or full license keys —
// callers pass safe fields only. Mentions are limited to the actor/customer
// user IDs via allowed_mentions.users so only intended users are notified.

const AUDIT_STATUS = {
  ok: { label: 'Success', color: 0x22c55e, icon: '✅' },
  warn: { label: 'Partial', color: 0xf59e0b, icon: '⚠️' },
  fail: { label: 'Failed', color: 0xef4444, icon: '❌' },
} as const
type AuditStatus = keyof typeof AUDIT_STATUS

const auditStatusOf = (result?: string): AuditStatus => {
  const r = (result || '').toLowerCase()
  if (/warn|fallback|skip|partial|role failed|unexpected|manual_review/.test(r)) return 'warn'
  if (/fail|error|denied|refus/.test(r)) return 'fail'
  return 'ok'
}

const DISCORD_ID = /^\d{15,25}$/
const asDiscordId = (v?: string | number | null) => {
  const s = v === null || v === undefined ? '' : String(v).trim()
  return DISCORD_ID.test(s) ? s : null
}

export const postAudit = async (env: Env, entry: {
  action: string
  actor?: string | null
  actorId?: string | null
  customerId?: string | null
  result?: string
  fields?: Record<string, string | number | null | undefined>
}) => {
  try {
    const channelId = (await getSetting(env, 'discord_audit_channel_id')).trim()
    if (!channelId) return

    const status = auditStatusOf(entry.result)
    const meta = AUDIT_STATUS[status]
    const fields = entry.fields || {}

    const actorId = asDiscordId(entry.actorId)
    const customerId = asDiscordId(entry.customerId) || asDiscordId(fields.Customer)

    const descriptionParts: string[] = []
    if (actorId) descriptionParts.push(`**Actor:** <@${actorId}>`)
    else if (entry.actor) descriptionParts.push(`**Actor:** ${entry.actor}`)
    if (customerId) descriptionParts.push(`**Customer:** <@${customerId}>`)

    const embedFields: any[] = [{
      name: 'Result',
      value: (entry.result && entry.result.trim() && entry.result.trim() !== 'ok'
        ? `${meta.label} — ${entry.result.trim()}`
        : meta.label).slice(0, 1024),
      inline: true,
    }]
    let count = 0
    for (const [k, v] of Object.entries(fields)) {
      if (count >= 24) break
      if (v === null || v === undefined || String(v) === '') continue
      embedFields.push({ name: String(k).slice(0, 250), value: String(v).slice(0, 1024), inline: true })
      count++
    }

    const embed = {
      title: `${meta.icon} ${entry.action}`.slice(0, 256),
      color: meta.color,
      description: descriptionParts.join('\n').slice(0, 2048) || undefined,
      fields: embedFields,
      footer: { text: 'SpoFex Security Audit' },
      timestamp: new Date().toISOString(),
    }

    const mentionIds = [actorId, customerId].filter((v): v is string => !!v)
    await discordFetch(env, `/channels/${channelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        embeds: [embed],
        allowed_mentions: { parse: [], users: mentionIds },
      }),
    })
  } catch (e) {
    console.error('audit post failed:', e)
  }
}

// ---------- Settings helpers ----------

export const getSetting = async (env: Env, key: string): Promise<string> => {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<any>()
  return row?.value ?? ''
}

export const getDiscordSettings = async (env: Env) => {
  const keys = [
    'discord_guild_id', 'discord_orders_channel_id', 'discord_admin_role_id',
    'discord_ticket_category_id', 'discord_invite', 'discord_subscription_role_id',
    'require_server_member', 'auto_create_ticket', 'auto_grant_role',
  ]
  const placeholders = keys.map(() => '?').join(',')
  const rows = await env.DB.prepare(`SELECT key, value FROM settings WHERE key IN (${placeholders})`).bind(...keys).all<any>()
  const map: Record<string, string> = {}
  for (const r of rows.results) map[r.key] = r.value
  return {
    guildId: map.discord_guild_id || '',
    ordersChannelId: map.discord_orders_channel_id || '',
    adminRoleId: map.discord_admin_role_id || '',
    ticketCategoryId: map.discord_ticket_category_id || '',
    invite: map.discord_invite || '',
    requireMember: map.require_server_member === '1' || map.require_server_member === 'true',
    autoTicket: map.auto_create_ticket === '1' || map.auto_create_ticket === 'true',
    autoGrantRole: map.auto_grant_role === '1' || map.auto_grant_role === 'true',
    subscriptionRoleId: map.discord_subscription_role_id || '',
  }
}

// ---------- Membership ----------

// Exact username match (case-insensitive). Returns the guild member object or null.
export const findMemberByUsername = async (env: Env, guildId: string, username: string) => {
  const data: any = await discordFetch(
    env,
    `/guilds/${guildId}/members/search?query=${encodeURIComponent(username)}&limit=10`
  )
  const members = Array.isArray(data) ? data : data?.members || []
  const lower = username.trim().toLowerCase()
  return members.find((m: any) => (m.user?.username || '').toLowerCase() === lower) || null
}

// ---------- Orders ----------

// Items belonging to an order. Returns null for legacy orders with no
// order_items rows — callers fall back to the order's own columns.
export const getOrderItems = async (env: Env, orderId: string) => {
  try {
    const rows = await env.DB.prepare(
      `SELECT oi.*, p.name as product_name, pl.label as plan_label
       FROM order_items oi
       JOIN products p ON oi.product_id = p.id
       JOIN plans pl ON oi.plan_id = pl.id
       WHERE oi.order_id = ? ORDER BY oi.id`
    ).bind(orderId).all<any>()
    return rows.results.length ? rows.results : null
  } catch {
    return null
  }
}

export const orderEmbed = (order: any, opts?: { status?: string; proofUrl?: string; items?: any[] }) => {
  const items = opts?.items?.length ? opts.items : null
  const fields: any[] = []
  if (items) {
    fields.push({
      name: 'Items',
      value: items.slice(0, 15).map((i: any) =>
        `• ${i.product_name || 'Item'} — ${i.plan_label || ''} ×${i.quantity}`
      ).join('\n'),
      inline: false,
    })
  } else {
    fields.push(
      { name: 'Product', value: order.product_name || order.product || 'N/A', inline: true },
      { name: 'Plan', value: order.plan_label || order.plan || 'N/A', inline: true },
    )
  }
  fields.push(
    { name: 'Price', value: `$${((order.amount_cents || 0) / 100).toFixed(2)}`, inline: true },
    { name: 'Quantity', value: String(order.quantity || 1), inline: true },
    { name: 'Discord', value: order.discord || 'N/A', inline: true },
    { name: 'Payment', value: order.payment_method || 'N/A', inline: true },
    { name: 'Order', value: order.short_id || order.id, inline: false },
  )
  if (order.tx_id) fields.push({ name: 'TX ID', value: order.tx_id, inline: false })
  if (opts?.proofUrl) fields.push({ name: 'Receipt', value: `[View receipt](${opts.proofUrl})`, inline: false })
  if (opts?.status) fields.push({ name: 'Status', value: opts.status, inline: true })

  const multi = (opts?.items?.length || 0) > 1
  return {
    title: multi ? '🛒 New Order' : `🛒 New Order — ${order.product_name || order.product || 'RobRun'}`,
    color: 0x8b5cf6,
    fields,
    timestamp: new Date().toISOString(),
  }
}

const orderButtons = (orderId: string) => ({
  type: 1,
  components: [
    { type: 2, style: 3, label: '✅ Confirm Payment - Deliver License', custom_id: `order_accept:${orderId}` },
    { type: 2, style: 4, label: '❌ Reject', custom_id: `order_reject:${orderId}` },
    { type: 2, style: 1, label: '🎫 Open ticket', custom_id: `order_ticket:${orderId}` },
  ],
})

// Post a new pending order to the orders channel with Accept/Reject buttons.
// Returns true if posted via bot.
export const postOrderToDiscord = async (env: Env, orderId: string, proofUrl?: string | null) => {
  const s = await getDiscordSettings(env)
  if (!s.guildId || !s.ordersChannelId) return false

  const order = await env.DB.prepare(
    `SELECT o.*, p.name as product_name, pl.label as plan_label
     FROM orders o JOIN products p ON o.product_id = p.id JOIN plans pl ON o.plan_id = pl.id
     WHERE o.id = ?`
  ).bind(orderId).first<any>()
  if (!order) return false

  const items = await getOrderItems(env, orderId)
  const embed = orderEmbed(order, { proofUrl: proofUrl || undefined, items: items || undefined })

  // Ping the admin role so new orders get noticed. Customer input is never
  // mentioned — embeds don't ping, and content contains only the role mention.
  const content = s.adminRoleId ? `<@&${s.adminRoleId}>` : undefined

  const msg: any = await discordFetch(env, `/channels/${s.ordersChannelId}/messages`, {
    method: 'POST',
    body: JSON.stringify({
      content,
      embeds: [embed],
      components: [orderButtons(orderId)],
      allowed_mentions: { parse: [], roles: s.adminRoleId ? [s.adminRoleId] : [] },
    }),
  })
  if (msg?.id) {
    await env.DB.prepare('UPDATE orders SET discord_message_id = ? WHERE id = ?').bind(msg.id, orderId).run()
  }
  return true
}

// Patch the posted order message in #orders (status + components).
const patchOrderMessage = async (env: Env, orderId: string, status: string, components: any[]) => {
  const s = await getDiscordSettings(env)
  if (!s.guildId || !s.ordersChannelId) return
  const order: any = await env.DB.prepare(
    `SELECT o.*, p.name as product_name, pl.label as plan_label
     FROM orders o JOIN products p ON o.product_id = p.id JOIN plans pl ON o.plan_id = pl.id
     WHERE o.id = ?`
  ).bind(orderId).first()
  if (!order?.discord_message_id) return
  try {
    const items = await getOrderItems(env, orderId)
    await discordFetch(env, `/channels/${s.ordersChannelId}/messages/${order.discord_message_id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        embeds: [orderEmbed(order, { status, items: items || undefined })],
        components,
      }),
    })
  } catch (e) {
    console.error('patchOrderMessage failed:', e)
  }
}

// Update the posted order message in #orders (status + remove action buttons).
// Used when an order is marked paid outside the Accept button (e.g. ticket "Give access").
export const markOrderMessagePaid = async (env: Env, orderId: string) => {
  await patchOrderMessage(env, orderId, '✅ Paid', [])
}

// Buttons shown on a paid order whose license is not yet fulfilled.
export const licensePendingButtons = (orderId: string) => [{
  type: 1,
  components: [
    { type: 2, style: 3, label: '✅ Payment Confirmed', custom_id: 'noop', disabled: true },
    { type: 2, style: 3, label: '🔑 Confirm License', custom_id: `order_license:${orderId}` },
    { type: 2, style: 4, label: 'Cancel', custom_id: `order_cancel:${orderId}` },
  ],
}]

// After Accept (Confirm Payment): paid state + Confirm License button.
// License issuance is a separate step — never happens here.
export const markOrderMessageVerified = async (env: Env, orderId: string) => {
  const order: any = await env.DB.prepare('SELECT verified_by_name FROM orders WHERE id = ?').bind(orderId).first()
  const who = order?.verified_by_name ? ` — confirmed by ${order.verified_by_name}` : ''
  await patchOrderMessage(env, orderId, `✅ Paid${who}`, licensePendingButtons(orderId))
}

// After Confirm License: reflect fulfillment state on the order message.
export const markOrderMessageLicense = async (env: Env, orderId: string, licenseStatus: string) => {
  const order: any = await env.DB.prepare('SELECT verified_by_name FROM orders WHERE id = ?').bind(orderId).first()
  const who = order?.verified_by_name ? ` — confirmed by ${order.verified_by_name}` : ''
  if (licenseStatus === 'fulfilled') {
    await patchOrderMessage(env, orderId, `✅ Paid — License Delivered${who}`, [{
      type: 1,
      components: [
        { type: 2, style: 3, label: '🔑 License Delivered', custom_id: 'noop', disabled: true },
        { type: 2, style: 1, label: '📨 Resend key DM', custom_id: `order_redeliver:${orderId}` },
        { type: 2, style: 4, label: 'Cancel', custom_id: `order_cancel:${orderId}` },
      ],
    }])
  } else {
    // partial/failed/processing — keep Confirm License available for retry
    await patchOrderMessage(env, orderId, `✅ Paid — License ${licenseStatus === 'partial' ? 'partially delivered' : 'pending'}${who}`, licensePendingButtons(orderId))
  }
}

// After Cancel: show cancelled state, drop the Cancel button.
export const markOrderMessageCancelled = async (env: Env, orderId: string, actorName?: string) => {
  const who = actorName ? ` — by ${actorName}` : ''
  await patchOrderMessage(env, orderId, `❌ Cancelled${who}`, [{
    type: 1,
    components: [{ type: 2, style: 4, label: '❌ Cancelled', custom_id: 'noop', disabled: true }],
  }])
}

// Best-effort bot permission check for a channel: OR of @everyone + the
// bot member's role permissions, minus @everyone deny overwrites. Discord's
// own 403 on the actual post remains the authoritative check for role-level
// overwrites — this just gives a clear error before we try.
export const botChannelPermissions = async (env: Env, guildId: string, _channelId: string, chan: any) => {
  try {
    // Discord does NOT accept the literal "@me" as a user id on
    // /guilds/{id}/members/{user.id} (400 Invalid Form Body, user_id) —
    // resolve the authenticated bot identity first, validate it is a real
    // snowflake, then look the member up by that id.
    const meUser: any = await discordFetch(env, '/users/@me')
      .catch((e) => { throw new Error(`bot identity lookup failed: ${e?.message || e}`) })
    const botId = String(meUser?.id || '')
    if (!/^\d{5,25}$/.test(botId)) {
      throw new Error('bot identity lookup returned no valid user id')
    }
    const me: any = await discordFetch(env, `/guilds/${guildId}/members/${botId}`)
      .catch((e) => { throw new Error(`bot member lookup failed: ${e?.message || e}`) })
    const roleIds: string[] = Array.isArray(me?.roles) ? me.roles : []
    let perms = 0n
    const everyone: any = await discordFetch(env, `/guilds/${guildId}/roles/${guildId}`).catch(() => null)
    if (everyone?.permissions) perms |= BigInt(everyone.permissions)
    for (const rid of roleIds) {
      const r: any = await discordFetch(env, `/guilds/${guildId}/roles/${rid}`).catch(() => null)
      if (r?.permissions) perms |= BigInt(r.permissions)
    }
    const ow = Array.isArray(chan?.permission_overwrites) ? chan.permission_overwrites : []
    for (const o of ow) {
      if (o.type === 0 && String(o.id) === String(guildId)) perms &= ~BigInt(o.deny || '0')
    }
    const missing: string[] = []
    if (!(perms & 1024n)) missing.push('View Channel')
    if (!(perms & 2048n)) missing.push('Send Messages')
    if (!(perms & 16384n)) missing.push('Embed Links')
    return missing.length ? { ok: false, missing: missing.join(', ') } : { ok: true }
  } catch (e) {
    return { ok: false, missing: `permission lookup failed (${e instanceof Error ? e.message.slice(0, 120) : 'unknown'})` }
  }
}

// ---------- Order status transitions ----------

// Shared accept/reject logic used by buttons AND the admin panel.
// Only acts once: orders already paid/cancelled are left untouched.
export const updateOrderStatus = async (env: Env, orderId: string, status: 'paid' | 'cancelled' | 'refunded', origin?: string, opts?: { skipTicket?: boolean; actor?: { id: string; name?: string } }) => {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first<any>()
  if (!order) return { ok: false, error: 'Order not found' }
  if (order.status !== 'pending') return { ok: true, already: true, status: order.status }

  if (status === 'paid') {
    // Payment confirmation never issues licenses or grants roles —
    // fulfillment is a separate Confirm License step.
    await env.DB.prepare(
      `UPDATE orders SET status = 'paid', payment_status = 'paid', license_status = 'pending', updated_at = unixepoch(), verified_by = ?, verified_by_name = ? WHERE id = ? AND status = 'pending'`
    ).bind(opts?.actor?.id || null, opts?.actor?.name || null, orderId).run()
  } else {
    await env.DB.prepare(
      `UPDATE orders SET status = ?, payment_status = ?, updated_at = unixepoch(),
       cancelled_by = CASE WHEN ? = 'cancelled' THEN ? ELSE cancelled_by END,
       cancelled_by_name = CASE WHEN ? = 'cancelled' THEN ? ELSE cancelled_by_name END
       WHERE id = ? AND status = 'pending'`
    ).bind(status, order.payment_status,
      status, opts?.actor?.id || null, status, opts?.actor?.name || null, orderId).run()
  }

  // Auto-create ticket on approval
  let ticketError: string | undefined
  if (status === 'paid' && !opts?.skipTicket) {
    const s = await getDiscordSettings(env)
    if (s.autoTicket && s.guildId) {
      try {
        const full = await env.DB.prepare(
          `SELECT o.*, p.name as product_name, pl.label as plan_label
           FROM orders o JOIN products p ON o.product_id = p.id JOIN plans pl ON o.plan_id = pl.id
           WHERE o.id = ?`
        ).bind(orderId).first<any>()
        const channelId = await createTicketForOrder(env, full || order, origin)
        if (channelId) {
          await env.DB.prepare('UPDATE orders SET ticket_channel_id = ? WHERE id = ?').bind(channelId, orderId).run()
        }
      } catch (e) {
        console.error('Ticket creation failed:', e)
        ticketError = e instanceof Error ? e.message : String(e)
      }
    }
  }

  return { ok: true, status, ticketError }
}

// ---------- Tickets ----------

const PERMS = {
  VIEW_CHANNEL: 1024n,
  SEND_MESSAGES: 2048n,
  READ_MESSAGE_HISTORY: 65536n,
  EMBED_LINKS: 16384n,
  MANAGE_MESSAGES: 8192n,
}

const allowFor = (...bits: bigint[]) => bits.reduce((a, b) => a | b, 0n).toString()

export const createTicketForOrder = async (env: Env, order: any, origin?: string, opts?: { support?: boolean }) => {
  const s = await getDiscordSettings(env)
  if (!s.guildId || !s.ordersChannelId) return null

  const memberId = order.discord_member_id || null
  const overwrites: any[] = [
    { id: s.guildId, type: 0, deny: PERMS.VIEW_CHANNEL.toString() },
    {
      id: s.adminRoleId || s.guildId,
      type: 0,
      allow: allowFor(PERMS.VIEW_CHANNEL, PERMS.SEND_MESSAGES, PERMS.READ_MESSAGE_HISTORY, PERMS.EMBED_LINKS, PERMS.MANAGE_MESSAGES),
    },
  ]
  if (memberId) {
    overwrites.push({
      id: memberId,
      type: 1,
      allow: allowFor(PERMS.VIEW_CHANNEL, PERMS.SEND_MESSAGES, PERMS.READ_MESSAGE_HISTORY, PERMS.EMBED_LINKS),
    })
  }

  const channel: any = await discordFetch(env, `/guilds/${s.guildId}/channels`, {
    method: 'POST',
    body: JSON.stringify({
      name: `order-${order.short_id || order.id}`,
      type: 0,
      parent_id: s.ticketCategoryId || undefined,
      topic: `Order ${order.short_id || order.id} — ${order.discord || 'customer'}`,
      permission_overwrites: overwrites,
    }),
  })

  const proofUrl = order.proof_image_url
    ? `${origin || ''}${order.proof_image_url}`
    : null

  const statusLabel = opts?.support ? '🎫 Support Ticket' : '✅ Paid'

  // Ping the admin role on every new ticket; customer input never mentions
  const content = s.adminRoleId ? `<@&${s.adminRoleId}>` : undefined

  // Support tickets get Give access + Close; approval tickets get Close only
  // (access was already granted on accept).
  const components = opts?.support
    ? [{
        type: 1,
        components: [
          { type: 2, style: 3, label: '✅ Deliver License', custom_id: `ticket_grant:${order.id}` },
          { type: 2, style: 4, label: '🔒 Close ticket', custom_id: 'ticket_close' },
        ],
      }]
    : [{
        type: 1,
        components: [{ type: 2, style: 4, label: '🔒 Close ticket', custom_id: 'ticket_close' }],
      }]

  const items = await getOrderItems(env, order.id)

  await discordFetch(env, `/channels/${channel.id}/messages`, {
    method: 'POST',
    body: JSON.stringify({
      content,
      embeds: [orderEmbed(order, { status: statusLabel, proofUrl: proofUrl?.startsWith('http') ? proofUrl : undefined, items: items || undefined })],
      components,
      // Never echo customer input or codes — delivery is manual
      allowed_mentions: { parse: [], roles: s.adminRoleId ? [s.adminRoleId] : [] },
    }),
  })
  return channel.id as string
}
