// Rate limiting storage (in production, use KV or Durable Objects)
const rateLimitMap = new Map<string, { count: number; resetTime: number }>()

export function checkRateLimit(ip: string, limit: number = 10, windowMs: number = 60000): boolean {
  const now = Date.now()
  const record = rateLimitMap.get(ip)

  if (!record || now > record.resetTime) {
    rateLimitMap.set(ip, { count: 1, resetTime: now + windowMs })
    return true
  }

  if (record.count >= limit) {
    return false
  }

  record.count++
  return true
}

export function getClientIP(request: Request): string {
  return request.headers.get('CF-Connecting-IP') || 
         request.headers.get('X-Forwarded-For') || 
         'unknown'
}

// ---------- Distributed rate limiting (D1-backed, fixed window) ----------
// The in-memory Map above is per-isolate and trivially bypassed across
// Cloudflare's edge. This variant persists counters in D1 so limits hold
// across isolates/regions. Requires the `rate_limits` table (migration
// 0019); if the table is missing or D1 errors, it falls back to the
// in-memory limiter so protection never disappears silently.

type RateLimitEnv = { DB?: { prepare(sql: string): any } }

export const checkRateLimitD1 = async (
  env: RateLimitEnv,
  bucket: string,
  limit: number,
  windowMs: number
): Promise<boolean> => {
  try {
    if (!env.DB) throw new Error('no db')
    const windowStart = Math.floor(Date.now() / windowMs) * windowMs
    // Fast path: increment only while under the limit in this window.
    const upd = await env.DB.prepare(
      'UPDATE rate_limits SET count = count + 1 WHERE bucket = ? AND window_start = ? AND count < ?'
    ).bind(bucket, windowStart, limit).run()
    if ((upd as any)?.meta?.changes) return true
    // No row for this window, or limit reached — distinguish via SELECT.
    const row: any = await env.DB.prepare(
      'SELECT count FROM rate_limits WHERE bucket = ? AND window_start = ?'
    ).bind(bucket, windowStart).first()
    if (row && row.count >= limit) return false
    await env.DB.prepare(
      'INSERT OR REPLACE INTO rate_limits (bucket, window_start, count) VALUES (?, ?, 1)'
    ).bind(bucket, windowStart).run()
    return true
  } catch {
    // Table missing / D1 error — degrade to per-isolate limiting.
    return checkRateLimit(bucket, limit, windowMs)
  }
}
