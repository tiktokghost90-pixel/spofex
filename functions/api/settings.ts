import type { Env } from '../../types/env'

// Public settings that can be exposed to frontend
const PUBLIC_SETTINGS = [
  'discord_invite',
  'discord_username',
  'accent_color',
  'logo_url',
  'binance_id',
  'usdt_address',
  'usdt_network',
  'binance_icon_url',
  'usdt_icon_url',
  'other_payment_icon_url',
  'other_payment_label'
]

export async function onRequestGet({ env }: { env: Env }) {
  try {
    // Only return public settings
    const placeholders = PUBLIC_SETTINGS.map(() => '?').join(',')
    const settings = await env.DB.prepare(
      `SELECT key, value FROM settings WHERE key IN (${placeholders})`
    ).bind(...PUBLIC_SETTINGS).all()

    const settingsMap = settings.results.reduce((acc: any, s: any) => {
      acc[s.key] = s.value
      return acc
    }, {})

    return new Response(JSON.stringify({ settings: settingsMap }), {
      headers: { 'Content-Type': 'application/json' }
    })

  } catch (error) {
    console.error('Error fetching settings:', error)
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    })
  }
}

export async function onRequestPost({ request, env }: { request: Request; env: Env }) {
  try {
    // Check for admin authentication via Cloudflare Access
    const authHeader = request.headers.get('CF-Access-Authenticated-User-Email')
    
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    const body: any = await request.json()
    const { settings } = body

    if (!settings || typeof settings !== 'object') {
      return new Response(JSON.stringify({ error: 'Invalid settings' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Never allow updating sensitive settings via this endpoint
    const FORBIDDEN_KEYS = ['discord_webhook', 'admin_tag_name']
    
    // Update each setting
    for (const [key, value] of Object.entries(settings)) {
      if (FORBIDDEN_KEYS.includes(key)) {
        continue // Skip sensitive settings
      }
      
      await env.DB.prepare(
        'INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, unixepoch())'
      ).bind(key, String(value)).run()
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: { 'Content-Type': 'application/json' }
    })

  } catch (error) {
    console.error('Error updating settings:', error)
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    })
  }
}
