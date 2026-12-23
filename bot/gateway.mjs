// Minimal Discord Gateway presence bot for SpoFex.
// Keeps the bot user "online" in member lists. All interactions
// (buttons, /giveaccess, /grants) are still handled by the Cloudflare
// Worker's HTTP Interactions endpoint — this process only holds the
// Gateway connection for presence.
//
// Run:  node bot/gateway.mjs        (reads DISCORD_BOT_TOKEN from env or .env)
// Keep alive 24/7: pm2 start bot/gateway.mjs --name spofex-bot && pm2 save

import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// --- Load DISCORD_BOT_TOKEN from env or .env (never commit .env) ---
let token = process.env.DISCORD_BOT_TOKEN
if (!token && existsSync(resolve(root, '.env'))) {
  for (const line of readFileSync(resolve(root, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*DISCORD_BOT_TOKEN\s*=\s*(.+?)\s*$/)
    if (m) token = m[1].replace(/^["']|["']$/g, '')
  }
}
if (!token) {
  console.error('DISCORD_BOT_TOKEN is not set. Put it in .env or the environment.')
  process.exit(1)
}

const GATEWAY = 'wss://gateway.discord.gg/?v=10&encoding=json'
const INTENTS = 0 // presence only — no events needed

let ws = null
let heartbeatTimer = null
let seq = null
let sessionId = null
let resumeGatewayUrl = null
let shouldReconnect = true
let heartbeatInterval = 41250
let lastHeartbeatAck = true
let zombieCheck = null

const send = (op, data) => {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op, d: data }))
}

const identify = () => send(2, {
  token,
  intents: INTENTS,
  properties: { os: 'windows', browser: 'spofex-gateway', device: 'spofex-gateway' },
})

const resume = () => send(6, { token, session_id: sessionId, seq })

const startHeartbeat = (interval) => {
  heartbeatInterval = interval
  clearInterval(heartbeatTimer)
  heartbeatTimer = setInterval(() => {
    if (!lastHeartbeatAck) {
      console.warn('Heartbeat ACK missed — reconnecting')
      ws?.close()
      return
    }
    lastHeartbeatAck = false
    send(1, seq)
    // Zombie connection check: if no heartbeat ack within 2 intervals, reconnect
    clearTimeout(zombieCheck)
    zombieCheck = setTimeout(() => {
      if (!lastHeartbeatAck) { console.warn('Heartbeat timeout — reconnecting'); ws?.close() }
    }, heartbeatInterval * 2)
  }, heartbeatInterval)
}

function connect(url = GATEWAY) {
  console.log('Connecting to Discord Gateway...')
  ws = new WebSocket(url)

  ws.onopen = () => console.log('WebSocket open')

  ws.onmessage = (event) => {
    let payload
    try { payload = JSON.parse(event.data) } catch { return }
    const { op, d, s, t } = payload
    if (s != null) seq = s

    switch (op) {
      case 10: // Hello
        startHeartbeat(d.heartbeat_interval)
        if (sessionId && resumeGatewayUrl) {
          ws.close() // reconnect to resume URL instead
          connect(resumeGatewayUrl)
          return
        }
        identify()
        break
      case 0: // Dispatch
        if (t === 'READY') {
          sessionId = d.session_id
          resumeGatewayUrl = d.resume_gateway_url
          console.log(`Online as ${d.user?.username}#${d.user?.discriminator ?? '0'} (${d.user?.id})`)
        }
        break
      case 1: // Heartbeat request from server
        send(1, seq)
        break
      case 7: // Reconnect
        ws.close()
        break
      case 9: // Invalid Session
        sessionId = null
        setTimeout(() => connect(), d ? 5000 : 1000)
        return // don't double-connect via onclose
      case 11: // Heartbeat ACK
        lastHeartbeatAck = true
        break
    }
  }

  ws.onclose = (e) => {
    console.log(`Disconnected (code ${e.code})`)
    clearInterval(heartbeatTimer)
    clearTimeout(zombieCheck)
    if (shouldReconnect) setTimeout(() => connect(resumeGatewayUrl || GATEWAY), 5000)
  }

  ws.onerror = (e) => console.error('WebSocket error:', e.message || e)
}

process.on('SIGINT', () => { shouldReconnect = false; ws?.close(); process.exit(0) })
process.on('SIGTERM', () => { shouldReconnect = false; ws?.close(); process.exit(0) })

connect()
