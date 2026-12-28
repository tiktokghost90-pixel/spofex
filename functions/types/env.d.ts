export interface Env {
  DB: D1Database
  PROOFS: R2Bucket
  ASSETS: Fetcher
  ADMIN_TOKEN?: string
  DISCORD_BOT_TOKEN?: string
  DISCORD_PUBLIC_KEY?: string
  DISCORD_APPLICATION_ID?: string
  DISCORD_CLIENT_ID?: string
  DISCORD_CLIENT_SECRET?: string
  OAUTH_STATE_SECRET?: string
  LICENSE_KEY_KEK?: string
  API_BASE?: string
  WEBHOOK_SECRET?: string
  BOT_API_KEY?: string
}
