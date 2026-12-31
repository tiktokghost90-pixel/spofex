import type { Env } from '../../types/env'
import { updateOrderStatus, discordFetch, getDiscordSettings, getSetting, createTicketForOrder, markOrderMessageVerified, markOrderMessageLicense, inspectChannelAccess, postAudit } from './discord/lib'
import { revokeGrant, acceptOrderWithGrant, ALL_COMMANDS, setGrantDisabled, cancelPaidOrder } from './discord/grants'
import { fulfillOrder, retryDelivery } from './license/fulfill'
import { retryBackendRevoke, processBackendRevokes } from './license/revoke'
import { backendProductCatalog, isSupportedLicenseProduct, licenseConfigured, VALID_BACKEND_PRODUCTS } from './license/client'

const json = (body: any, status = 200) =>
  Response.json(body, { status, headers: { 'content-type': 'application/json' } })

function isAdmin(request: Request, env: Env): boolean {
  const token = (env as any).ADMIN_TOKEN
  if (!token) return false
  return request.headers.get('authorization') === `Bearer ${token}`
}

async function mapProducts(env: Env, admin = false) {
  const products = await env.DB.prepare('SELECT * FROM products ORDER BY sort_order ASC, created_at ASC').all<any>()
  const out = []
  for (const p of products.results) {
    const plans = await env.DB.prepare(
      'SELECT * FROM plans WHERE product_id = ? ORDER BY duration_value'
    ).bind(p.id).all<any>()
    const mappedPlans = []
    for (const pl of plans.results) {
      mappedPlans.push({
        id: pl.id,
        label: pl.label,
        value: pl.duration_value,
        price: pl.price_cents / 100,
        price_cents: pl.price_cents,
        visible: pl.visible,
      })
    }
    out.push({
      id: p.id,
      name: p.name,
      about: p.description ?? p.about ?? '',
      image: p.image_url ?? p.image ?? '',
      license_product: p.license_product || null,
      visible: p.visible,
      sort_order: p.sort_order ?? 0,
      plans: mappedPlans,
    })
  }
  if (admin) return out
  return out.filter((p: any) => p.visible !== 0)
    .map((p: any) => ({ ...p, plans: p.plans.filter((pl: any) => pl.visible !== 0) }))
}

export async function handleAdminApi(request: Request, env: Env, action: string): Promise<Response> {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized' }, 401)
  const method = request.method.toUpperCase()

  try {
    // ---------- PRODUCTS ----------
    if (action === 'products' && method === 'GET') {
      return json({ products: await mapProducts(env, true) })
    }
    if (action === 'products' && method === 'POST') {
      const body: any = await request.json()
      const { action: op, id, name, about, image, license_product } = body

      // Launcher license assignment — validated against the live backend
      // catalog when reachable; empty clears the assignment.
      let licenseProduct: string | null = null
      if (license_product != null && String(license_product).trim() !== '') {
        const v = String(license_product).trim().toLowerCase()
        if (!(await isSupportedLicenseProduct(env, v))) {
          return json({ error: `Invalid Launcher license "${license_product}" — must be a product supported by the license backend` }, 400)
        }
        licenseProduct = v
      }

      if (op === 'create') {
        if (!id || !name) return json({ error: 'id and name required' }, 400)
        const maxOrder = await env.DB.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM products').first<any>()
        await env.DB.prepare(
          'INSERT INTO products (id, name, description, image_url, sort_order, license_product) VALUES (?, ?, ?, ?, ?, ?)'
        ).bind(id, name, about || '', image || '', maxOrder?.next || 1, licenseProduct).run()
        const defaults = [
          ['1 Week', 1], ['2 Weeks', 2], ['1 Month', 4], ['Lifetime', 999],
        ]
        for (const [label, value] of defaults) {
          await env.DB.prepare(
            `INSERT INTO plans (product_id, label, duration_value, duration_unit, price_cents, visible)
             VALUES (?, ?, ?, 'custom', 0, 1)`
          ).bind(id, label, value).run()
        }
        return json({ success: true })
      }
      if (op === 'update') {
        const { sort_order } = body
        // license_product present in the payload → apply validated value
        // (null clears); absent → leave the existing assignment untouched.
        const hasLicenseField = Object.prototype.hasOwnProperty.call(body, 'license_product')
        await env.DB.prepare(
          `UPDATE products SET name = ?, description = ?, image_url = ?, updated_at = unixepoch(),
           sort_order = COALESCE(?, sort_order)
           ${hasLicenseField ? ', license_product = ?' : ''}
           WHERE id = ?`
        ).bind(name, about || '', image || '', sort_order != null ? Math.floor(Number(sort_order)) : null,
          ...(hasLicenseField ? [licenseProduct] : []), id).run()
        return json({ success: true })
      }
      if (op === 'restore') {
        await env.DB.prepare('UPDATE products SET visible = 1, updated_at = unixepoch() WHERE id = ?').bind(id).run()
        await env.DB.prepare('UPDATE plans SET visible = 1, updated_at = unixepoch() WHERE product_id = ?').bind(id).run()
        await postAudit(env, {
          action: 'Product restored (admin panel)', actor: 'Admin panel', result: 'ok',
          fields: { Product: id },
        })
        return json({ success: true })
      }
      if (op === 'delete') {
        // Hard-delete only when nothing references the product — orders and
        // grants must keep their history (and orders.product_id has
        // ON DELETE CASCADE, which would wipe orders!).
        const refs = await env.DB.prepare(
          `SELECT (SELECT COUNT(*) FROM orders WHERE product_id = ?) +
                  (SELECT COUNT(*) FROM grants WHERE product_id = ?) +
                  (SELECT COUNT(*) FROM order_items WHERE product_id = ?) AS c`
        ).bind(id, id, id).first<any>()
        if ((refs?.c || 0) === 0) {
          await env.DB.prepare('DELETE FROM codes WHERE product_id = ?').bind(id).run()
          await env.DB.prepare('DELETE FROM plans WHERE product_id = ?').bind(id).run()
          await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(id).run()
          await postAudit(env, {
            action: 'Product permanently deleted (admin panel)', actor: 'Admin panel', result: 'ok',
            fields: { Product: id },
          })
          return json({ success: true, deleted: true })
        }
        // Has history → hide from store but keep the row
        await env.DB.prepare('UPDATE products SET visible = 0, updated_at = unixepoch() WHERE id = ?').bind(id).run()
        await env.DB.prepare('UPDATE plans SET visible = 0 WHERE product_id = ?').bind(id).run()
        await postAudit(env, {
          action: 'Product hidden — has order/grant history (admin panel)', actor: 'Admin panel', result: 'ok',
          fields: { Product: id, References: refs?.c ?? 0 },
        })
        return json({ success: true, hidden: true })
      }
      return json({ error: 'Unknown action' }, 400)
    }

    // ---------- LICENSE PRODUCT CATALOG ----------
    // License products/entitlements the Launcher backend actually supports,
    // discovered live from GET /bot/types (distinct `product` values).
    if (action === 'license_catalog' && method === 'GET') {
      if (!licenseConfigured(env)) {
        return json({
          products: VALID_BACKEND_PRODUCTS.map(id => ({ id, types: 0 })),
          source: 'fallback',
          warning: 'License backend is not configured — showing supported products',
        })
      }
      try {
        const catalog = await backendProductCatalog(env)
        return json({ products: catalog, source: 'backend' })
      } catch (e: any) {
        // Backend unreachable — still offer the known license products so
        // the selector stays usable; server-side validation still applies.
        return json({
          products: VALID_BACKEND_PRODUCTS.map(id => ({ id, types: 0 })),
          source: 'fallback',
          warning: `Live catalog unavailable (${e?.message || 'backend error'}) — showing supported products`,
        })
      }
    }

    // ---------- PLANS ----------
    if (action === 'plans' && method === 'POST') {
      const body: any = await request.json()
      const op = body.action || 'price'

      if (op === 'add') {
        const { product_id, label, duration_value, price_cents } = body
        if (!product_id || !label) return json({ error: 'product_id and label required' }, 400)
        const result = await env.DB.prepare(
          `INSERT INTO plans (product_id, label, duration_value, duration_unit, price_cents, visible)
           VALUES (?, ?, ?, 'custom', ?, 1)`
        ).bind(product_id, String(label), Math.floor(Number(duration_value) || 0), Math.round(Number(price_cents) || 0)).run()
        return json({ success: true, plan_id: (result.meta as any)?.last_row_id })
      }

      if (op === 'toggle') {
        const { plan_id, visible } = body
        if (!plan_id || visible == null) return json({ error: 'plan_id and visible required' }, 400)
        await env.DB.prepare(
          'UPDATE plans SET visible = ?, updated_at = unixepoch() WHERE id = ?'
        ).bind(visible ? 1 : 0, plan_id).run()
        return json({ success: true })
      }

      if (op === 'delete') {
        const { plan_id } = body
        if (!plan_id) return json({ error: 'plan_id required' }, 400)
        try {
          await env.DB.prepare('DELETE FROM plans WHERE id = ?').bind(plan_id).run()
        } catch {
          return json({ error: 'Cannot delete plan with existing orders — disable it instead' }, 400)
        }
        return json({ success: true })
      }

      // default: update price
      const { plan_id, price_cents } = body
      if (!plan_id || price_cents == null) return json({ error: 'plan_id and price_cents required' }, 400)
      await env.DB.prepare(
        'UPDATE plans SET price_cents = ?, updated_at = unixepoch() WHERE id = ?'
      ).bind(Math.round(price_cents), plan_id).run()
      return json({ success: true })
    }

    // ---------- ORDERS ----------
    if (action === 'orders' && method === 'GET') {
      const orders = await env.DB.prepare(
        `SELECT o.*, p.name as product_name, pl.label as plan_label,
                (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) as item_count
         FROM orders o
         JOIN products p ON o.product_id = p.id
         JOIN plans pl ON o.plan_id = pl.id
         ORDER BY o.created_at DESC LIMIT 500`
      ).all<any>()
      return json({
        orders: orders.results.map((o: any) => ({
          id: o.id,
          short_id: o.short_id || o.id,
          product: o.product_name,
          plan: o.plan_label,
          items: o.item_count || 1,
          price: o.amount_cents / 100,
          discord: o.discord,
          method: o.payment_method,
          txid: o.tx_id,
          status: o.status,
          license_status: o.license_status || 'none',
          revoke_status: o.revoke_status || 'none',
          revoke_error: o.revoke_error || null,
          discord_verified: !!o.discord_verified_at,
          verified_by: o.verified_by_name || null,
          cancelled_by: o.cancelled_by_name || null,
          coupon: o.coupon_code,
          proof: o.proof_image_url,
          date: o.created_at ? new Date(o.created_at * 1000).toISOString() : null,
        })),
      })
    }
    if (action === 'orders' && method === 'POST') {
      const body: any = await request.json()
      const { id, status } = body

      // Open a support ticket for an order (no grant, stays pending)
      if (body.open_ticket) {
        if (!id) return json({ error: 'id required' }, 400)
        const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<any>()
        if (!order) return json({ error: 'Order not found' }, 404)
        if (order.ticket_channel_id) {
          const cfg = await getDiscordSettings(env)
          return json({ success: true, channel_id: order.ticket_channel_id, guild_id: cfg.guildId, existing: true })
        }
        const full = await env.DB.prepare(
          `SELECT o.*, p.name as product_name, pl.label as plan_label
           FROM orders o JOIN products p ON o.product_id = p.id JOIN plans pl ON o.plan_id = pl.id
           WHERE o.id = ?`
        ).bind(id).first<any>()
        const origin = new URL(request.url).origin
        const channelId = await createTicketForOrder(env, full || order, origin, { support: true })
        if (!channelId) return json({ error: 'Could not create ticket — check Discord settings' }, 502)
        await env.DB.prepare('UPDATE orders SET ticket_channel_id = ? WHERE id = ?').bind(channelId, id).run()
        const cfg = await getDiscordSettings(env)
        return json({ success: true, channel_id: channelId, guild_id: cfg.guildId })
      }

      // Trigger license fulfillment for a paid order (same pipeline as the
      // Discord Confirm License button)
      if (body.fulfill_license) {
        if (!id) return json({ error: 'id required' }, 400)
        const f = await fulfillOrder(env, id)
        await markOrderMessageLicense(env, id, f.licenseStatus || 'failed')
        return json({ success: f.ok, license_status: f.licenseStatus, fulfilled: f.fulfilled, failed: f.failed, errors: f.errors || (f.error ? [f.error] : []), grants_error: f.grantsError || null, warning: f.grantsError ? 'Licenses delivered but D1 grant mirror is inconsistent — retry fulfillment to resync.' : undefined })
      }

      // Retry Discord DM delivery for a fulfilled order
      if (body.resend_dm) {
        if (!id) return json({ error: 'id required' }, 400)
        const r = await retryDelivery(env, id)
        return json({ success: r.ok, error: r.error })
      }

      // Retry backend subscription revocation for a cancelled order.
      // Re-checks shared purchases and uses the persisted externalIds;
      // idempotent and claim-guarded against concurrent retries.
      if (body.retry_revoke) {
        if (!id) return json({ error: 'id required' }, 400)
        const r = await retryBackendRevoke(env, id)
        return json({ success: r.ok, revoke_status: r.revokeStatus, error: r.revokeError || r.error })
      }

      if (!id || !['pending', 'paid', 'cancelled', 'refunded'].includes(status)) {
        return json({ error: 'id and valid status required' }, 400)
      }
      const order = await env.DB.prepare('SELECT id, status, discord_member_id FROM orders WHERE id = ?').bind(id).first<any>()
      if (!order) return json({ error: 'Order not found' }, 404)

      if (status === 'refunded') {
        // Payment refund status stays separate from backend revocation:
        // mark refunded, revoke this order's D1 grants/codes, then run the
        // SAME safe revocation service used by order cancellation. If
        // backend revocation can't proceed safely the response flags it.
        await env.DB.prepare('UPDATE orders SET status = ?, updated_at = unixepoch() WHERE id = ?').bind(status, id).run()
        const grants = await env.DB.prepare(
          'SELECT id FROM grants WHERE order_id = ? AND revoked = 0'
        ).bind(id).all<any>()
        for (const g of grants.results) {
          await revokeGrant(env, g.id, { id: 'admin-panel', name: 'Admin panel' })
        }
        await env.DB.prepare(
          `UPDATE codes SET status = 'available', order_id = NULL, sold_at = NULL WHERE order_id = ?`
        ).bind(id).run()
        const revoke = await processBackendRevokes(env, id)
        await postAudit(env, {
          action: 'Order refunded (admin panel)', actor: 'Admin panel', customerId: order.discord_member_id,
          result: ['failed', 'pending', 'manual_review'].includes(revoke.revokeStatus || '')
            ? `warning: backend revoke ${revoke.revokeStatus || 'pending'}` : 'ok',
          fields: { Order: id, BackendRevoke: revoke.revokeStatus || 'n/a', RevokeError: revoke.revokeError || null },
        })
        return json({
          success: true,
          revoke_status: revoke.revokeStatus,
          revoke_error: revoke.revokeError || null,
          warning: ['failed', 'pending', 'manual_review'].includes(revoke.revokeStatus || '')
            ? 'Payment marked refunded but backend access revocation needs attention — see revoke status.'
            : undefined,
        })
      }

      // Cancelling an already-PAID order must go through the full cancel
      // pipeline (grants, codes, backend revoke) — updateOrderStatus only
      // handles pending orders and would silently no-op here.
      if (status === 'cancelled' && order.status === 'paid') {
        const r = await cancelPaidOrder(env, id, { id: 'admin-panel', name: 'Admin panel' })
        if (!r.ok) return json({ error: r.error || 'Failed' }, 400)
        await postAudit(env, {
          action: 'Paid order cancelled (admin panel)', actor: 'Admin panel', customerId: order.discord_member_id,
          result: ['failed', 'pending', 'manual_review'].includes(r.revokeStatus || '')
            ? `warning: backend revoke ${r.revokeStatus || 'pending'}` : 'ok',
          fields: { Order: id, BackendRevoke: r.revokeStatus || 'n/a', RevokeError: r.revokeError || null },
        })
        return json({ success: true, revoke_status: r.revokeStatus, revoke_error: r.revokeError || null })
      }

      // Shared logic with the Discord bot buttons — assigns code once, creates ticket on approval
      const origin = new URL(request.url).origin
      const result = status === 'paid'
        ? await acceptOrderWithGrant(env, id, origin)
        : await updateOrderStatus(env, id, status as 'paid' | 'cancelled', origin)
      if (!result.ok) return json({ error: result.error || 'Failed' }, 400)
      if (status === 'paid') await markOrderMessageVerified(env, id)
      await postAudit(env, {
        action: `Order ${status === 'paid' ? 'approved' : status + 'd'} (admin panel)`,
        actor: 'Admin panel', customerId: order.discord_member_id,
        result: result.already ? `already ${result.status}` : 'ok',
        fields: { Order: id, NewStatus: status },
      })
      return json({ success: true })
    }

    // ---------- DISCORD COMMAND REGISTRATION ----------
    if (action === 'commands' && method === 'POST') {
      const appId = (env as any).DISCORD_APPLICATION_ID
      const cfg = await getDiscordSettings(env)
      const missing: string[] = []
      if (!appId) missing.push('DISCORD_APPLICATION_ID')
      if (!(env as any).DISCORD_BOT_TOKEN) missing.push('DISCORD_BOT_TOKEN')
      if (!cfg.guildId) missing.push('discord_guild_id')
      if (missing.length) return json({ error: 'Missing: ' + missing.join(', ') }, 400)
      try {
        // Guild-scoped commands appear instantly (global commands can take ~1h)
        const result = await discordFetch(env, `/applications/${appId}/guilds/${cfg.guildId}/commands`, {
          method: 'PUT',
          body: JSON.stringify(ALL_COMMANDS),
        })
        return json({ success: true, response: result })
      } catch (e: any) {
        return json({ error: e.message || 'Discord registration failed' }, 502)
      }
    }

    // ---------- GRANTS ----------
    if (action === 'grants' && method === 'GET') {
      const rows = await env.DB.prepare(
        `SELECT g.*, COALESCE(g.product_name, p.name) AS resolved_product, COALESCE(g.plan_label, pl.label) AS resolved_plan
         FROM grants g
         LEFT JOIN plans pl ON g.plan_id = pl.id
         LEFT JOIN products p ON g.product_id = p.id
         ORDER BY g.created_at DESC LIMIT 300`
      ).all<any>()
      const now = Math.floor(Date.now() / 1000)
      return json({
        grants: rows.results.map((g: any) => ({
          id: g.id,
          member_id: g.member_id,
          discord_user: g.discord_user,
          product: g.resolved_product || g.product_name,
          plan: g.resolved_plan || g.plan_label,
          product_id: g.product_id,
          role_id: g.role_id,
          order_id: g.order_id,
          starts_at: g.starts_at,
          expires_at: g.expires_at,
          added_by: g.added_by,
          removed_by: g.removed_by,
          active: !g.revoked && !g.disabled && g.expires_at > now,
          disabled: !!g.disabled,
          revoked: !!g.revoked,
        })),
      })
    }
    if (action === 'grants' && method === 'POST') {
      const body: any = await request.json()
      const { id, grant_action } = body
      if (!id) return json({ error: 'id required' }, 400)
      const gInfo: any = await env.DB.prepare('SELECT member_id, product_name, plan_label, disabled FROM grants WHERE id = ?').bind(Number(id)).first()
      if (grant_action === 'toggle') {
        const grant = await env.DB.prepare('SELECT disabled FROM grants WHERE id = ?').bind(Number(id)).first<any>()
        if (!grant) return json({ error: 'Grant not found' }, 404)
        const result = await setGrantDisabled(env, Number(id), !grant.disabled)
        if (!result.ok) return json({ error: result.error || 'Failed' }, 400)
        await postAudit(env, {
          action: grant.disabled ? 'Grant reactivated (admin panel)' : 'Grant deactivated (admin panel)',
          actor: 'Admin panel', customerId: gInfo?.member_id, result: 'ok',
          fields: { Grant: `#${id}`, Customer: gInfo?.member_id, Product: gInfo?.product_name, Plan: gInfo?.plan_label },
        })
        return json({ success: true })
      }
      const result = await revokeGrant(env, Number(id), { id: 'admin-panel', name: 'Admin panel' })
      if (!result.ok) return json({ error: result.error || 'Failed' }, 400)
      await postAudit(env, {
        action: 'Grant revoked (admin panel)',
        actor: 'Admin panel', customerId: gInfo?.member_id, result: 'ok',
        fields: { Grant: `#${id}`, Customer: gInfo?.member_id, Product: gInfo?.product_name, Plan: gInfo?.plan_label },
      })
      return json({ success: true })
    }

    // ---------- SETTINGS ----------
    if (action === 'settings' && method === 'GET') {
      const rows = await env.DB.prepare('SELECT key, value FROM settings').all<any>()
      const settings = rows.results.reduce((acc: any, r: any) => { acc[r.key] = r.value; return acc }, {})
      const bot_status = {
        guild_id: !!settings.discord_guild_id,
        orders_channel: !!settings.discord_orders_channel_id,
        admin_role: !!settings.discord_admin_role_id,
        ticket_category: !!settings.discord_ticket_category_id,
        subscription_role: !!settings.discord_subscription_role_id,
        license_center_channel: !!settings.license_center_channel_id,
        audit_channel: !!settings.discord_audit_channel_id,
        bot_token: !!(env as any).DISCORD_BOT_TOKEN,
        public_key: !!(env as any).DISCORD_PUBLIC_KEY,
        application_id: !!(env as any).DISCORD_APPLICATION_ID,
      }
      return json({ settings, bot_status })
    }
    if (action === 'settings' && method === 'POST') {
      const body: any = await request.json()
      const settings = body.settings
      if (!settings || typeof settings !== 'object') return json({ error: 'Invalid settings' }, 400)
      for (const [key, value] of Object.entries(settings)) {
        await env.DB.prepare(
          'INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, unixepoch())'
        ).bind(key, String(value)).run()
      }
      return json({ success: true })
    }

    // ---------- OG LINK PREVIEW IMAGE ----------
    // POST { image: 'data:image/...;base64,...' | null } — validates magic
    // bytes + size, stores in R2 (survives redeploys), sets og_image flag.
    // The public URL is /api/og-image; removing restores the default banner.
    if (action === 'og_image' && method === 'POST') {
      const body: any = await request.json().catch(() => ({}))
      const setFlag = (v: string) => env.DB.prepare(
        'INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, unixepoch())'
      ).bind('og_image', v).run()

      if (body?.image === null || body?.image === undefined || body?.remove === true) {
        await env.PROOFS.delete('og/preview').catch(() => {})
        await setFlag('0')
        return json({ success: true, og_image_url: null })
      }

      const dataUrl = String(body.image || '')
      const m = dataUrl.match(/^data:image\/(png|jpe?g|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/s)
      if (!m) return json({ error: 'Invalid image — must be a PNG, JPEG, GIF, or WebP data URL' }, 400)
      if (dataUrl.length > 7_000_000) return json({ error: 'Image too large — maximum ~5 MB' }, 400)

      let bytes: Uint8Array
      try {
        const bin = atob(m[2].replace(/\s+/g, ''))
        bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
      } catch {
        return json({ error: 'Image data could not be decoded' }, 400)
      }
      if (bytes.length > 5 * 1024 * 1024) return json({ error: 'Image too large — maximum 5 MB' }, 400)
      if (bytes.length < 32) return json({ error: 'Image file is too small to be valid' }, 400)

      // Magic-byte validation — declared MIME is not trusted.
      const kind = m[1].toLowerCase()
      const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
      const isJpg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      const isGif = bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
      const isWebp = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
        && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
      const ok = (kind === 'png' && isPng) || (kind.startsWith('jp') && isJpg) || (kind === 'gif' && isGif) || (kind === 'webp' && isWebp)
      if (!ok) return json({ error: 'Image content does not match a supported format (PNG/JPEG/GIF/WebP)' }, 400)

      const contentType = kind === 'png' ? 'image/png' : kind === 'gif' ? 'image/gif' : kind === 'webp' ? 'image/webp' : 'image/jpeg'
      await env.PROOFS.put('og/preview', bytes, { httpMetadata: { contentType } })
      await setFlag('1')
      return json({ success: true, og_image_url: '/api/og-image' })
    }

    // ---------- WEBSITE PROFILE AVATAR ----------
    // POST { image: 'data:image/...;base64,...' | null } — same validation
    // as og_image; stores in R2 at avatar/profile, sets avatar_url setting.
    // The public URL is /api/avatar; removing restores "no picture".
    if (action === 'avatar_image' && method === 'POST') {
      const body: any = await request.json().catch(() => ({}))
      const setAvatarUrl = (v: string) => env.DB.prepare(
        'INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, unixepoch())'
      ).bind('avatar_url', v).run()

      if (body?.image === null || body?.image === undefined || body?.remove === true) {
        await env.PROOFS.delete('avatar/profile').catch(() => {})
        await setAvatarUrl('')
        return json({ success: true, avatar_url: null })
      }

      const dataUrl = String(body.image || '')
      const m = dataUrl.match(/^data:image\/(png|jpe?g|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/s)
      if (!m) return json({ error: 'Invalid image — must be a PNG, JPEG, GIF, or WebP data URL' }, 400)
      if (dataUrl.length > 7_000_000) return json({ error: 'Image too large — maximum ~5 MB' }, 400)

      let bytes: Uint8Array
      try {
        const bin = atob(m[2].replace(/\s+/g, ''))
        bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
      } catch {
        return json({ error: 'Image data could not be decoded' }, 400)
      }
      if (bytes.length > 5 * 1024 * 1024) return json({ error: 'Image too large — maximum 5 MB' }, 400)
      if (bytes.length < 32) return json({ error: 'Image file is too small to be valid' }, 400)

      // Magic-byte validation — declared MIME is not trusted.
      const kind = m[1].toLowerCase()
      const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
      const isJpg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      const isGif = bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
      const isWebp = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
        && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
      const ok = (kind === 'png' && isPng) || (kind.startsWith('jp') && isJpg) || (kind === 'gif' && isGif) || (kind === 'webp' && isWebp)
      if (!ok) return json({ error: 'Image content does not match a supported format (PNG/JPEG/GIF/WebP)' }, 400)

      const contentType = kind === 'png' ? 'image/png' : kind === 'gif' ? 'image/gif' : kind === 'webp' ? 'image/webp' : 'image/jpeg'
      await env.PROOFS.put('avatar/profile', bytes, { httpMetadata: { contentType } })
      await setAvatarUrl('/api/avatar')
      return json({ success: true, avatar_url: '/api/avatar' })
    }

    // ---------- COUPONS ----------
    if (action === 'coupons' && method === 'GET') {
      const rows = await env.DB.prepare('SELECT * FROM coupons ORDER BY created_at DESC').all<any>()
      return json({ coupons: rows.results })
    }
    if (action === 'coupons' && method === 'POST') {
      const body: any = await request.json()
      const { action: op, code, discount_percent } = body
      if (op === 'add') {
        if (!code || !discount_percent) return json({ error: 'code and discount_percent required' }, 400)
        try {
          await env.DB.prepare(
            'INSERT INTO coupons (code, discount_percent, active) VALUES (?, ?, 1)'
          ).bind(String(code).toUpperCase(), Math.floor(discount_percent)).run()
        } catch {
          return json({ error: 'Coupon code already exists' }, 400)
        }
        return json({ success: true })
      }
      if (op === 'toggle') {
        await env.DB.prepare('UPDATE coupons SET active = 1 - active, updated_at = unixepoch() WHERE code = ?').bind(code).run()
        return json({ success: true })
      }
      if (op === 'delete') {
        await env.DB.prepare('DELETE FROM coupons WHERE code = ?').bind(code).run()
        return json({ success: true })
      }
      return json({ error: 'Unknown action' }, 400)
    }

    // ---------- DISCORD CHANNEL ACCESS TEST ----------
    // Admin-panel diagnostics: verifies the bot can actually reach and post
    // in a channel. POST { channel_id?, post_test? } — channel_id defaults to
    // the configured License Center channel. post_test sends a real embed and
    // immediately deletes it to prove View/Send/Embed end-to-end.
    if (action === 'discord_test' && method === 'POST') {
      const cfg = await getDiscordSettings(env)
      if (!cfg.guildId) return json({ error: 'Discord guild not configured' }, 400)

      let body: any = {}
      try { body = await request.json() } catch { /* empty body ok */ }
      const rawChannel = String(body?.channel_id || (await getSetting(env, 'license_center_channel_id')) || '').trim()
      if (!rawChannel) return json({ error: 'No channel ID provided and License Center Channel ID is not configured', ok: false }, 400)
      if (!/^\d{15,25}$/.test(rawChannel)) {
        return json({ error: `Invalid channel ID "${rawChannel}" — must be a numeric Discord channel ID`, ok: false }, 400)
      }

      const report = await inspectChannelAccess(env, cfg.guildId, rawChannel)
      const out: any = { ...report, ok: report.ok }

      if (report.ok && body?.post_test) {
        try {
          const msg: any = await discordFetch(env, `/channels/${rawChannel}/messages`, {
            method: 'POST',
            body: JSON.stringify({
              embeds: [{
                title: 'SpoFex Bot Access Test',
                description: 'This is an automated access test from the SpoFex admin panel. It will be deleted immediately.',
                color: 0x22c55e,
                footer: { text: 'SpoFex Admin Diagnostics' },
                timestamp: new Date().toISOString(),
              }],
              allowed_mentions: { parse: [] },
            }),
          })
          out.post_test = { ok: true, message_id: msg?.id }
          try {
            await discordFetch(env, `/channels/${rawChannel}/messages/${msg?.id}`, { method: 'DELETE' })
            out.post_test.deleted = true
          } catch {
            out.post_test.deleted = false
            out.post_test.delete_error = 'Test message posted but could not be auto-deleted'
          }
        } catch (e: any) {
          out.ok = false
          out.post_test = {
            ok: false,
            discord_code: typeof e?.discordCode === 'number' ? e.discordCode : undefined,
            discord_status: typeof e?.discordStatus === 'number' ? e.discordStatus : undefined,
            error: e instanceof Error ? e.message.slice(0, 200) : String(e),
          }
        }
      }

      console.log('discord_test', JSON.stringify({
        guild_id: cfg.guildId, channel_id: rawChannel, bot_user_id: report.bot_user_id,
        channel_type: report.channel_type, ok: out.ok,
        effective_permissions: report.effective_permissions,
        missing_permissions: report.missing_permissions,
        discord_code: report.discord_code ?? out.post_test?.discord_code,
        stage: report.stage,
      }))
      return json(out)
    }

    // ---------- LICENSE CENTER PANEL ----------
    // Posts (or updates) the persistent "My License" panel in the channel
    // configured via settings.license_center_channel_id. Panel message id +
    // channel id are stored in settings so re-posting edits the same message
    // instead of spamming; a channel change retires the old panel safely.
    if (action === 'license_panel' && method === 'POST') {
      const cfg = await getDiscordSettings(env)
      if (!cfg.guildId) return json({ error: 'Discord guild not configured' }, 400)

      const rawChannel = (await getSetting(env, 'license_center_channel_id')).trim()
      if (!rawChannel) return json({ error: 'License Center Channel ID is not configured — set it in Settings → Discord first' }, 400)
      if (!/^\d{15,25}$/.test(rawChannel)) {
        return json({ error: `Invalid License Center Channel ID "${rawChannel}" — must be a numeric Discord channel ID` }, 400)
      }
      const channelId = rawChannel

      // Verify channel access with Discord's real effective permissions:
      // fetches the channel fresh, checks guild membership/type, computes
      // base role permissions (Administrator-aware) + channel overwrites,
      // and reports the exact missing permission names or API error code.
      const report = await inspectChannelAccess(env, cfg.guildId, channelId)
      if (!report.ok) {
        return json({
          error: report.message || `Bot cannot post in channel ${channelId}`,
          stage: report.stage,
          discord_code: report.discord_code,
          missing_permissions: report.missing_permissions,
          channel_type: report.channel_type,
        }, report.stage === 'channel_fetch' || report.stage === 'api_error' ? 502 : 400)
      }

      const rows = await env.DB.prepare(
        `SELECT key, value FROM settings WHERE key IN ('license_panel_message_id','license_panel_channel_id')`
      ).all<any>()
      const saved: any = {}
      for (const r of rows.results) saved[r.key] = r.value

      const payload = {
        embeds: [{
          title: '🔑 SpoFex — Check Your License',
          description: 'Click the **My License** button below to view your license key, subscription details, remaining time, and current license status.\n\nKeep your license information private and secure.',
          color: 0x1e1f22,
          footer: { text: 'SpoFex License System' },
          timestamp: new Date().toISOString(),
        }],
        components: [{
          type: 1,
          components: [{ type: 2, style: 1, label: 'My License', custom_id: 'my_license', emoji: { name: '🔑' } }],
        }],
        allowed_mentions: { parse: [] },
      }

      // Same channel → patch the existing message, never duplicate.
      if (saved.license_panel_message_id && saved.license_panel_channel_id === channelId) {
        await discordFetch(env, `/channels/${channelId}/messages/${saved.license_panel_message_id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        })
        return json({ success: true, updated: true, channel_id: channelId })
      }

      // Channel changed → retire the old panel (strip the button, mark moved)
      // so it can't be mistaken for the live one, then post fresh.
      if (saved.license_panel_message_id && saved.license_panel_channel_id) {
        try {
          await discordFetch(env, `/channels/${saved.license_panel_channel_id}/messages/${saved.license_panel_message_id}`, {
            method: 'PATCH',
            body: JSON.stringify({
              embeds: [{
                title: '🔑 SpoFex — Check Your License',
                description: `This License Center panel has moved to <#${channelId}>.`,
                color: 0x1e1f22,
                footer: { text: 'SpoFex License System' },
              }],
              components: [],
              allowed_mentions: { parse: [] },
            }),
          })
        } catch (e) {
          console.error('license_panel: failed to retire old panel:', e)
        }
      }

      const msg: any = await discordFetch(env, `/channels/${channelId}/messages`, {
        method: 'POST',
        body: JSON.stringify(payload),
      })
      for (const [k, v] of Object.entries({ license_panel_message_id: msg?.id, license_panel_channel_id: channelId })) {
        if (v) await env.DB.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, unixepoch())').bind(k, String(v)).run()
      }
      return json({ success: true, message_id: msg?.id, channel_id: channelId })
    }

    return json({ error: 'Not found' }, 404)
  } catch (error) {
    console.error('Admin API error:', error)
    return json({ error: 'Internal server error' }, 500)
  }
}
