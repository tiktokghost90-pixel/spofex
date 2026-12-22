type Stmt = { bind(...v: unknown[]): Stmt; first<R>(): Promise<R | null>; all(): Promise<{ results: unknown[] }>; run(): Promise<unknown> }
type Env = {
  DB: { prepare(sql: string): Stmt }
  PROOFS: { get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null> }
  ADMIN_PASSWORD_HASH?: string
  ADMIN_SALT?: string
  DISCORD_WEBHOOK_URL?: string
  PAY_BINANCE_ID?: string
  PAY_USDT_ADDRESS?: string
  PAY_USDT_NETWORK?: string
}

async function hash(password: string, salt: string) {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 100_000 }, key, 256)
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function onRequestPost({ request, env }: { request: Request; env: Env }) {
  const q = (sql: string, ...v: unknown[]) => env.DB.prepare(sql).bind(...v)
  const ip = request.headers.get('cf-connecting-ip') ?? 'local'
  const since = Date.now() - 900_000
  const fails = await q('SELECT COUNT(*) AS n FROM logins WHERE ip = ? AND created > ?', ip, since).first<{ n: number }>()
  if ((fails?.n ?? 0) >= 5) return Response.json({ error: 'locked' }, { status: 429 })
  const b = (await request.json().catch(() => ({}))) as Record<string, string>
  if (!env.ADMIN_PASSWORD_HASH || !env.ADMIN_SALT || (await hash(String(b.password), env.ADMIN_SALT)) !== env.ADMIN_PASSWORD_HASH) {
    await q('INSERT INTO logins VALUES (?, ?)', ip, Date.now()).run()
    return Response.json({ error: 'unauthorized' }, { status: 401 })
  }

  if (b.action === 'proof') {
    const file = await env.PROOFS.get(b.token)
    return file ? new Response(await file.arrayBuffer()) : new Response(null, { status: 404 })
  }
  if (b.action === 'settings') {
    for (const [key, value] of Object.entries(b.settings || {})) {
      await q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, String(value)).run()
    }
  }
  if (b.action === 'save_payment') {
    if (b.binance_id !== undefined) env.PAY_BINANCE_ID = String(b.binance_id)
    if (b.usdt_address !== undefined) env.PAY_USDT_ADDRESS = String(b.usdt_address)
    if (b.usdt_network !== undefined) env.PAY_USDT_NETWORK = String(b.usdt_network)
  }
  if (b.action === 'add_product') {
    await q('INSERT INTO products (id, name, about, visible) VALUES (?, ?, ?, 1)', b.product_id, b.product_name, b.product_about).run()
  }
  if (b.action === 'edit_product') {
    await q('UPDATE products SET name = ?, about = ?, visible = ? WHERE id = ?', b.product_name, b.product_about, b.visible === '1' ? 1 : 0, b.product_id).run()
  }
  if (b.action === 'approve') {
    // One statement picks an unused code; UNIQUE(order_token) stops a second one
    await q("UPDATE codes SET order_token = ?1 WHERE id = (SELECT c.id FROM codes c JOIN orders o ON o.product = c.product AND o.months = c.months WHERE o.token = ?1 AND o.status = 'pending' AND c.order_token IS NULL LIMIT 1) AND NOT EXISTS (SELECT 1 FROM codes WHERE order_token = ?1)", b.token).run()
    await q("UPDATE orders SET status = 'approved' WHERE token = ?1 AND status = 'pending' AND EXISTS (SELECT 1 FROM codes WHERE order_token = ?1)", b.token).run()
  }
  if (b.action === 'reject') await q("UPDATE orders SET status = 'rejected' WHERE token = ? AND status = 'pending'", b.token).run()
  if (b.action === 'price' && Number(b.price) > 0)
    await q('INSERT INTO plans VALUES (?, ?, ?) ON CONFLICT (product, months) DO UPDATE SET price_cents = excluded.price_cents', b.product, Number(b.months), Math.round(Number(b.price) * 100)).run()
  if (b.action === 'codes')
    for (const code of String(b.codes).split('\n').map((c) => c.trim()).filter(Boolean).slice(0, 100))
      await q('INSERT OR IGNORE INTO codes (product, months, code) VALUES (?, ?, ?)', b.product, Number(b.months), code).run()
  if ((b.action === 'approve' || b.action === 'reject') && env.DISCORD_WEBHOOK_URL) {
    const o = await q('SELECT status, discord FROM orders WHERE token = ?', b.token).first<{ status: string; discord: string }>()
    if (o) await fetch(env.DISCORD_WEBHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ allowed_mentions: { parse: [] }, content: `Order ${o.status}: ${o.discord}` }) }).catch(() => {})
  }

  const orders = await q('SELECT token, product, months, price_cents, discord, txid, status FROM orders ORDER BY created DESC LIMIT 100').all()
  const stock = await q('SELECT product, months, SUM(order_token IS NULL) AS left FROM codes GROUP BY product, months').all()
  const totals = await q("SELECT SUM(status = 'pending') AS pending, SUM(CASE WHEN status = 'approved' THEN price_cents ELSE 0 END) AS revenue FROM orders").first<object>()
  const settings = await q('SELECT key, value FROM settings').all()
  const products = await q('SELECT id, name, about, visible FROM products').all()
  return Response.json({
    orders: orders.results,
    stock: stock.results,
    totals,
    settings: Object.fromEntries(settings.results.map((s: any) => [s.key, s.value])),
    products: products.results,
    payment: { binance_id: env.PAY_BINANCE_ID ?? '', usdt_address: env.PAY_USDT_ADDRESS ?? '', usdt_network: env.PAY_USDT_NETWORK ?? '' }
  }, { headers: { 'cache-control': 'no-store' } })
}
