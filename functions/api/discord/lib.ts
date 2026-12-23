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

export const orderEmbed = (order: any, opts?: { status?: string; proofUrl?: string }) => {
  const fields: any[] = [
    { name: 'Product', value: order.product_name || order.product || 'N/A', inline: true },
    { name: 'Plan', value: order.plan_label || order.plan || 'N/A', inline: true },
    { name: 'Price', value: `$${((order.amount_cents || 0) / 100).toFixed(2)}`, inline: true },
    { name: 'Quantity', value: String(order.quantity || 1), inline: true },
    { name: 'Discord', value: order.discord || 'N/A', inline: true },
    { name: 'Payment', value: order.payment_method || 'N/A', inline: true },
    { name: 'Order', value: order.short_id || order.id, inline: false },
  ]
  if (order.tx_id) fields.push({ name: 'TX ID', value: order.tx_id, inline: false })
  if (opts?.proofUrl) fields.push({ name: 'Receipt', value: `[View receipt](${opts.proofUrl})`, inline: false })
  if (opts?.status) fields.push({ name: 'Status', value: opts.status, inline: true })

  return {
    title: `🛒 New Order — ${order.product_name || order.product || 'RobRun'}`,
    color: 0x8b5cf6,
    fields,
    timestamp: new Date().toISOString(),
  }
}

const orderButtons = (orderId: string) => ({
  type: 1,
  components: [
    { type: 2, style: 3, label: '✅ Accept', custom_id: `order_accept:${orderId}` },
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

  const embed = orderEmbed(order, { proofUrl: proofUrl || undefined })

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

// Update the posted order message in #orders (status + remove action buttons).
// Used when an order is marked paid outside the Accept button (e.g. ticket "Give access").
export const markOrderMessagePaid = async (env: Env, orderId: string) => {
  const s = await getDiscordSettings(env)
  if (!s.guildId || !s.ordersChannelId) return
  const order: any = await env.DB.prepare(
    `SELECT o.*, p.name as product_name, pl.label as plan_label
     FROM orders o JOIN products p ON o.product_id = p.id JOIN plans pl ON o.plan_id = pl.id
     WHERE o.id = ?`
  ).bind(orderId).first()
  if (!order?.discord_message_id) return
  try {
    await discordFetch(env, `/channels/${s.ordersChannelId}/messages/${order.discord_message_id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        embeds: [orderEmbed(order, { status: '✅ Paid' })],
        components: [],
      }),
    })
  } catch (e) {
    console.error('markOrderMessagePaid failed:', e)
  }
}

// ---------- Order status transitions ----------

const assignCode = async (env: Env, order: any) => {
  const code = await env.DB.prepare(
    `UPDATE codes SET status = 'sold', order_id = ?, sold_at = unixepoch()
     WHERE id = (SELECT id FROM codes WHERE plan_id = ? AND status = 'available' LIMIT 1)
     RETURNING code`
  ).bind(order.id, order.plan_id).first<any>()
  return code?.code ?? null
}

// Shared accept/reject logic used by buttons AND the admin panel.
// Only acts once: orders already paid/cancelled are left untouched.
export const updateOrderStatus = async (env: Env, orderId: string, status: 'paid' | 'cancelled' | 'refunded', origin?: string, opts?: { skipTicket?: boolean }) => {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first<any>()
  if (!order) return { ok: false, error: 'Order not found' }
  if (order.status !== 'pending') return { ok: true, already: true, status: order.status }

  let code: string | null = null
  if (status === 'paid') {
    // Reserve a code so stock can't be oversold — never exposed anywhere,
    // delivery is manual.
    code = await assignCode(env, order)
    if (!code) return { ok: false, error: 'No codes available for this plan' }
  }

  await env.DB.prepare(
    `UPDATE orders SET status = ?, payment_status = ?, updated_at = unixepoch() WHERE id = ? AND status = 'pending'`
  ).bind(status, status === 'paid' ? 'paid' : order.payment_status, orderId).run()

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
          { type: 2, style: 3, label: '✅ Give access', custom_id: `ticket_grant:${order.id}` },
          { type: 2, style: 4, label: '🔒 Close ticket', custom_id: 'ticket_close' },
        ],
      }]
    : [{
        type: 1,
        components: [{ type: 2, style: 4, label: '🔒 Close ticket', custom_id: 'ticket_close' }],
      }]

  await discordFetch(env, `/channels/${channel.id}/messages`, {
    method: 'POST',
    body: JSON.stringify({
      content,
      embeds: [orderEmbed(order, { status: statusLabel, proofUrl: proofUrl?.startsWith('http') ? proofUrl : undefined })],
      components,
      // Never echo customer input or codes — delivery is manual
      allowed_mentions: { parse: [], roles: s.adminRoleId ? [s.adminRoleId] : [] },
    }),
  })
  return channel.id as string
}
