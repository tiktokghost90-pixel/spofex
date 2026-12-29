import { useEffect, useState } from 'react'
import { fetchOrderStatus } from './data/store'

type License = {
  product: string
  plan: string
  quantity: number
  fulfillment_status?: string
  delivery_status?: string | null
  fulfillment_error?: string | null
  key?: string | null
}

export function OrderStatus({ token }: { token: string }) {
  const [order, setOrder] = useState<{
    id?: string; order_number?: string; status?: string; license_status?: string
    product?: string; plan?: string; discord_verified?: boolean
    discord_linked?: boolean; discord_linked_name?: string | null
    can_unlink?: boolean; discord_link_locked?: boolean
    items?: { product: string; plan: string; quantity: number }[] | null
    licenses?: License[] | null
    error?: string
  } | null>(null)
  const [unlinking, setUnlinking] = useState(false)
  const [unlinkError, setUnlinkError] = useState('')
  const load = () => {
    fetchOrderStatus(token)
      .then(setOrder)
      .catch(() => setOrder({ error: 'not_found' }))
  }
  useEffect(load, [token])

  const unlinkDiscord = async () => {
    setUnlinking(true); setUnlinkError('')
    try {
      const res = await fetch('/api/discord/unlink', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ order_token: token }),
      })
      const data: any = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) throw new Error(data?.error || 'Unlink failed')
      load()
    } catch (e) {
      setUnlinkError(e instanceof Error ? e.message : 'Unlink failed')
    } finally {
      setUnlinking(false)
    }
  }
  const labels: Record<string, string> = { pending: 'Pending', paid: 'Paid', cancelled: 'Cancelled', refunded: 'Refunded' }
  const licenseLabels: Record<string, string> = {
    none: 'Not started', pending: 'Pending', processing: 'Processing',
    fulfilled: 'Delivered', partial: 'Partially delivered', failed: 'Failed', unsupported: 'Unavailable',
  }
  return (
    <section className="wrap py-10">
      <p className="muted">Save this private link and do not share it.</p>
      <div className="panel mt-4 p-6">
        <p className="text-2xl font-bold">
          {!order ? 'Loading...' : order.status ? labels[order.status] || order.status : order.error === 'not_found' ? 'Order not found' : 'Error'}
        </p>
        {order?.order_number && <p className="muted mt-1 text-sm">Order <span className="font-mono font-semibold">#{order.order_number}</span></p>}
        {order?.license_status && order.license_status !== 'none' && (
          <p className="muted mt-1 text-sm">License: {licenseLabels[order.license_status] || order.license_status}</p>
        )}
        {order?.items?.length ? (
          <div className="mt-2 space-y-1">
            {order.items.map((i, idx) => (
              <p key={idx} className="muted">{i.product} — {i.plan} × {i.quantity}</p>
            ))}
          </div>
        ) : order?.product && (
          <p className="muted mt-2">{order.product} — {order.plan}</p>
        )}

        {order?.discord_linked && (
          <div className="mt-4 panel p-4">
            <p className="text-sm font-semibold">
              Discord linked{order.discord_linked_name ? ` — ${order.discord_linked_name}` : ''}
            </p>
            {order.can_unlink ? (
              <div className="mt-2 space-y-2">
                <p className="muted text-xs">Wrong account? Unlink it, then verify again with the correct Discord account. Licenses have not been issued yet, so nothing is lost.</p>
                <button type="button" className="btn btn-outline text-sm" onClick={unlinkDiscord} disabled={unlinking}>
                  {unlinking ? 'Unlinking…' : 'Unlink Discord account'}
                </button>
                {unlinkError && <p className="text-red-400 text-xs">{unlinkError}</p>}
              </div>
            ) : order.discord_link_locked ? (
              <p className="muted text-xs mt-1">This Discord account is locked — licenses were already issued to it and cannot be transferred.</p>
            ) : (
              <p className="muted text-xs mt-1">Verify with the linked Discord account to manage this order.</p>
            )}
          </div>
        )}
        {!order?.discord_linked && order?.status !== 'paid' && (
          <div className="mt-4 panel p-4 text-center space-y-2">
            <p className="muted text-sm">Link your Discord account now so your license is delivered automatically after payment.</p>
            <a
              href={`/api/discord/oauth/start?order_token=${encodeURIComponent(token)}`}
              className="btn btn-secondary inline-block text-sm"
            >
              Link Discord account
            </a>
          </div>
        )}
        {order?.discord_verified && order.licenses?.length ? (
          <div className="mt-4 space-y-3">
            {order.licenses.map((l, idx) => (
              <div key={idx} className="bg-[#080A10] p-4 rounded-lg">
                <p className="font-semibold">{l.product} — {l.plan}{l.quantity > 1 ? ` ×${l.quantity}` : ''}</p>
                <p className="muted text-sm">
                  {l.fulfillment_status === 'fulfilled'
                    ? l.key ? 'License key:' : 'License issued — key delivery pending'
                    : l.fulfillment_status === 'failed' ? 'Fulfillment failed — contact support'
                    : l.fulfillment_status === 'unsupported' ? 'This item cannot be licensed automatically — contact support'
                    : 'Awaiting license issuance'}
                  {l.delivery_status === 'failed' ? ' (DM delivery failed — key still available here)' : ''}
                </p>
                {l.key && (
                  <p className="mt-2 break-all select-all text-lg font-mono" dir="ltr">{l.key}</p>
                )}
                {l.fulfillment_error && l.fulfillment_status !== 'fulfilled' && (
                  <p className="muted text-xs mt-1">{l.fulfillment_error}</p>
                )}
              </div>
            ))}
          </div>
        ) : order?.status === 'paid' ? (
          <div className="mt-4 panel p-4 text-center space-y-3">
            <p className="muted">Your license is issued to your verified Discord account.</p>
            <a
              href={`/api/discord/oauth/start?order_token=${encodeURIComponent(token)}`}
              className="btn inline-block"
            >
              Verify Discord to view license
            </a>
          </div>
        ) : null}
      </div>
    </section>
  )
}
