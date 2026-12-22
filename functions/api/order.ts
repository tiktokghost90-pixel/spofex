type Stmt = { bind(...v: unknown[]): Stmt; first<R>(): Promise<R | null>; all(): Promise<{ results: unknown[] }>; run(): Promise<unknown> }
type Env = {
  DB: { prepare(sql: string): Stmt }
  PROOFS: { put(key: string, value: ArrayBuffer): Promise<unknown> }
  DISCORD_WEBHOOK_URL?: string
  PAY_BINANCE_ID?: string
  PAY_USDT_ADDRESS?: string
  PAY_USDT_NETWORK?: string
}
type Ctx = { request: Request; env: Env }

const json = (body: object, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

export async function onRequestPost({ request, env }: Ctx) {
  if (Number(request.headers.get('content-length') ?? 0) > 3_500_000) return json({ error: 'too_large' }, 413)
  const form = await request.formData().catch(() => null)
  if (!form) return json({ error: 'bad_request' }, 400)
  const text = (k: string) => String(form.get(k) ?? '').trim()
  const product = text('product'), months = Number(text('months')), discord = text('discord')
  const method = text('method'), txid = text('txid').toLowerCase(), file = form.get('proof')

  if (!/^[a-z0-9_.]{2,32}$/i.test(discord) || !['binance', 'usdt'].includes(method) || !/^[a-z0-9]{8,100}$/.test(txid))
    return json({ error: 'bad_request' }, 400)
  if (!(file instanceof File) || file.size > 3_000_000) return json({ error: 'bad_file' }, 400)
  const bytes = await file.arrayBuffer()
  const head = [...new Uint8Array(bytes.slice(0, 4))].map((b) => b.toString(16).padStart(2, '0')).join('')
  if (head !== '89504e47' && !head.startsWith('ffd8ff')) return json({ error: 'bad_file' }, 400)

  const ip = request.headers.get('cf-connecting-ip') ?? 'local'
  const now = Date.now()
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM orders WHERE ip = ? AND created > ?').bind(ip, now - 600_000).first<{ n: number }>()
  if ((recent?.n ?? 0) >= 5) return json({ error: 'rate_limited' }, 429)

  // The price always comes from the database, never from the browser
  const plan = await env.DB.prepare('SELECT price_cents FROM plans WHERE product = ? AND months = ?').bind(product, months).first<{ price_cents: number }>()
  if (!plan) return json({ error: 'unknown_plan' }, 400)
  if (await env.DB.prepare('SELECT 1 FROM orders WHERE txid = ?').bind(txid).first()) return json({ error: 'txid_used' }, 409)

  const binanceEnabled = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind('binance_enabled').first<{ value: string }>()
  const usdtEnabled = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind('usdt_enabled').first<{ value: string }>()
  const enabled = method === 'binance' ? (env.PAY_BINANCE_ID && binanceEnabled?.value === '1') : (env.PAY_USDT_ADDRESS && env.PAY_USDT_NETWORK && usdtEnabled?.value === '1')
  if (!enabled) return json({ error: 'method_disabled' }, 400)
  if (!(await env.DB.prepare('SELECT 1 FROM codes WHERE product = ? AND months = ? AND order_token IS NULL').bind(product, months).first()))
    return json({ error: 'out_of_stock' }, 409)

  const token = crypto.randomUUID()
  await env.PROOFS.put(token, bytes)
  try {
    await env.DB.prepare('INSERT INTO orders (token, product, months, price_cents, discord, method, txid, proof, ip, created) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .bind(token, product, months, plan.price_cents, discord, method, txid, token, ip, now).run()
  } catch {
    return json({ error: 'not_saved' }, 409)
  }
  if (env.DISCORD_WEBHOOK_URL) {
    await fetch(env.DISCORD_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ allowed_mentions: { parse: [] }, content: `New order: ${product} ${months}m, $${plan.price_cents / 100}, ${discord}` }),
    }).catch(() => {})
  }
  return json({ token })
}

export async function onRequestGet({ request, env }: Ctx) {
  const token = new URL(request.url).searchParams.get('token') ?? ''
  if (!token) {
    const { results } = await env.DB.prepare('SELECT product, months, price_cents, EXISTS(SELECT 1 FROM codes c WHERE c.product = p.product AND c.months = p.months AND order_token IS NULL) AS stock FROM plans p').all()
    const settings = await env.DB.prepare('SELECT key, value FROM settings').all()
    const settingsMap = Object.fromEntries(settings.results.map((s: any) => [s.key, s.value]))
    const products = await env.DB.prepare('SELECT id, name, about, visible FROM products WHERE visible = 1').all()
    return json({
      plans: results,
      binance: env.PAY_BINANCE_ID ?? '',
      usdt: env.PAY_USDT_ADDRESS ?? '',
      network: env.PAY_USDT_NETWORK ?? '',
      settings: settingsMap,
      products: products.results
    })
  }
  const order = await env.DB.prepare('SELECT o.product, o.months, price_cents, status, code FROM orders o LEFT JOIN codes c ON c.order_token = o.token WHERE token = ?').bind(token).first<object>()
  return order ? json(order) : json({ error: 'not_found' }, 404)
}
