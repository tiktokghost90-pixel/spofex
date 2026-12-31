import type { Env } from '../../types/env'

// ---------- Dynamic Open Graph / Twitter Card injection ----------
// The SPA's index.html ships a default OG block between SPOFEX_OG markers.
// For HTML responses the worker replaces that block with values from the
// admin-configurable settings (og_title / og_description / og_image) so
// Discord/Twitter scrapers get the latest preview in the initial HTML —
// no JavaScript required. Falls back to the built-in defaults.

export const OG_R2_KEY = 'og/preview'

export const OG_DEFAULTS = {
  title: 'SpoFex Store | Official Digital Store',
  description: 'SpoFex Store — official digital store for gift cards, game credits, and redeem codes.',
  imagePath: '/og-banner.png',
  imageWidth: 1200,
  imageHeight: 630,
} as const

const MARK_START = '<!--SPOFEX_OG-->'
const MARK_END = '<!--/SPOFEX_OG-->'

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export const buildOgBlock = (o: {
  title: string
  description: string
  imageUrl: string
  imageAlt?: string
  imageWidth?: number
  imageHeight?: number
}) => [
  '    <meta property="og:type" content="website" />',
  '    <meta property="og:site_name" content="SpoFex Store" />',
  `    <meta property="og:title" content="${escapeHtml(o.title)}" />`,
  `    <meta property="og:description" content="${escapeHtml(o.description)}" />`,
  '    <meta property="og:url" content="https://spofex.shop/" />',
  `    <meta property="og:image" content="${escapeHtml(o.imageUrl)}" />`,
  ...(o.imageWidth ? [`    <meta property="og:image:width" content="${o.imageWidth}" />`] : []),
  ...(o.imageHeight ? [`    <meta property="og:image:height" content="${o.imageHeight}" />`] : []),
  `    <meta property="og:image:alt" content="${escapeHtml(o.imageAlt || o.title)}" />`,
  '    <meta name="twitter:card" content="summary_large_image" />',
  `    <meta name="twitter:title" content="${escapeHtml(o.title)}" />`,
  `    <meta name="twitter:description" content="${escapeHtml(o.description)}" />`,
  `    <meta name="twitter:image" content="${escapeHtml(o.imageUrl)}" />`,
].join('\n')

// Replaces the marked OG block and <title> with admin-configured values.
// Returns the original HTML untouched when markers are absent or nothing is
// configured — zero cost for non-HTML/error responses.
export const injectOgMeta = async (html: string, env: Env, origin: string): Promise<string> => {
  if (!html.includes(MARK_START) || !html.includes(MARK_END)) return html

  let settings: Record<string, string> = {}
  try {
    const rows = await env.DB.prepare(
      "SELECT key, value FROM settings WHERE key IN ('og_title','og_description','og_image')"
    ).all<any>()
    for (const r of rows.results || []) settings[r.key] = String(r.value ?? '')
  } catch {
    return html // DB hiccup → serve defaults rather than breaking the page
  }

  // Nothing configured → the built-in defaults in index.html are already
  // correct; return untouched so the response stays byte-identical.
  const customImage = settings.og_image === '1' || settings.og_image === 'true'
  const hasTitle = !!(settings.og_title || '').trim()
  const hasDesc = !!(settings.og_description || '').trim()
  if (!customImage && !hasTitle && !hasDesc) return html

  const title = (settings.og_title || '').replace(/\s+/g, ' ').trim().slice(0, 200) || OG_DEFAULTS.title
  const description = (settings.og_description || '').replace(/\s+/g, ' ').trim().slice(0, 1000) || OG_DEFAULTS.description

  const block = buildOgBlock({
    title,
    description,
    imageUrl: customImage ? `${origin}/api/og-image` : `${origin}${OG_DEFAULTS.imagePath}`,
    imageAlt: title,
    imageWidth: customImage ? undefined : OG_DEFAULTS.imageWidth,
    imageHeight: customImage ? undefined : OG_DEFAULTS.imageHeight,
  })

  const start = html.indexOf(MARK_START)
  const end = html.indexOf(MARK_END)
  if (start === -1 || end === -1 || end < start) return html
  let out = html.slice(0, start + MARK_START.length) + '\n' + block + '\n    ' + html.slice(end)
  out = out.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`)
  return out
}

// ---------- Public OG image endpoint ----------
// Streams the admin-uploaded banner from R2. Unguessable-ish fixed key is
// fine: it's a public marketing image, not sensitive data.
export const onRequestGet = async ({ env }: { env: Env }) => {
  try {
    const obj = await env.PROOFS.get(OG_R2_KEY)
    if (!obj) {
      return new Response(JSON.stringify({ error: 'No custom preview image' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      })
    }
    const contentType = obj.httpMetadata?.contentType || 'image/png'
    return new Response(obj.body, {
      headers: {
        'content-type': contentType,
        'cache-control': 'public, max-age=3600',
        'x-content-type-options': 'nosniff',
      },
    })
  } catch {
    return new Response(JSON.stringify({ error: 'Image unavailable' }), {
      status: 502,
      headers: { 'content-type': 'application/json' },
    })
  }
}
