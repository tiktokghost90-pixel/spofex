export interface Env {
  DB: D1Database
  PROOFS: R2Bucket
  ASSETS: Fetcher
  ADMIN_TOKEN?: string
  DISCORD_BOT_TOKEN?: string
  DISCORD_PUBLIC_KEY?: string
}
