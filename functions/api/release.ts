import type { Env } from '../../types/env'

// GET /api/release/latest — public launcher release manifest.
// Written exclusively by the admin-only /setupdate Discord command.
// Contains no secrets; the launcher verifies sha256 before installing.
export const onRequestGet = async ({ env }: { env: Env }) => {
  try {
    const row: any = await env.DB.prepare(
      `SELECT value FROM settings WHERE key = 'launcher_release'`
    ).first()
    if (!row?.value) return Response.json({ error: 'no_release' }, { status: 404 })
    const r = JSON.parse(row.value)
    return Response.json(
      {
        ok: true,
        version: r.version,
        name: r.name,
        filename: r.filename,
        url: r.url,
        notes: r.notes || '',
        required: !!r.required,
        sha256: r.sha256,
        sizeBytes: r.sizeBytes || null,
        publishedAt: r.publishedAt || null,
        updatedAt: r.updatedAt || null,
      },
      { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=60' } }
    )
  } catch (e) {
    console.error('release manifest error:', e)
    return Response.json({ error: 'manifest_error' }, { status: 500 })
  }
}
