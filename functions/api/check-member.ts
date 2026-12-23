import type { Env } from '../../types/env'
import { checkRateLimit, getClientIP } from './utils/rate-limit'
import { getDiscordSettings, findMemberByUsername } from './discord/lib'

// POST /api/check-member { username } — exact-match guild member lookup.
// Rate-limited; the order endpoint verifies again independently.
export async function onRequestPost({ request, env }: { request: Request; env: Env }) {
  const ip = getClientIP(request)
  if (!checkRateLimit(`checkmember:${ip}`, 10, 60000)) {
    return Response.json({ error: 'Too many requests' }, { status: 429 })
  }

  let username = ''
  try {
    const body: any = await request.json()
    username = String(body?.username || '').trim()
  } catch {
    return Response.json({ error: 'Invalid request' }, { status: 400 })
  }
  if (!username || username.length > 32) {
    return Response.json({ error: 'Invalid username' }, { status: 400 })
  }
  if (!checkRateLimit(`checkmember:${username.toLowerCase()}`, 5, 60000)) {
    return Response.json({ error: 'Too many requests' }, { status: 429 })
  }

  const cfg = await getDiscordSettings(env)

  // Report exactly what's missing so it can be surfaced in admin
  const missing: string[] = []
  if (!cfg.guildId) missing.push('discord_guild_id')
  if (!(env as any).DISCORD_BOT_TOKEN) missing.push('DISCORD_BOT_TOKEN')
  if (missing.length) {
    console.error('check-member: bot not configured, missing:', missing.join(', '))
    return Response.json({ error: 'bot_not_configured', missing }, { status: 503 })
  }

  try {
    const member = await findMemberByUsername(env, cfg.guildId, username)
    return Response.json({ verified: !!member?.user?.id })
  } catch (e) {
    console.error('check-member lookup failed:', e)
    return Response.json({ error: 'lookup_failed' }, { status: 502 })
  }
}
