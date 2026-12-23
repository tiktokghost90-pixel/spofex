import { useEffect, useState } from 'react'
import { fetchOrderStatus } from './data/store'

export function OrderStatus({ token }: { token: string }) {
  const [order, setOrder] = useState<{ id?: string; order_number?: string; status?: string; code?: string; product?: string; plan?: string; items?: { product: string; plan: string; quantity: number }[] | null; error?: string } | null>(null)
  useEffect(() => {
    fetchOrderStatus(token)
      .then(setOrder)
      .catch(() => setOrder({ error: 'not_found' }))
  }, [token])
  const labels: Record<string, string> = { pending: 'Pending', paid: 'Paid', cancelled: 'Cancelled', refunded: 'Refunded' }
  return (
    <section className="wrap py-10">
      <p className="muted">Save this private link and do not share it.</p>
      <div className="panel mt-4 p-6">
        <p className="text-2xl font-bold">
          {!order ? 'Loading...' : order.status ? labels[order.status] || order.status : order.error === 'not_found' ? 'Order not found' : 'Error'}
        </p>
        {order?.items?.length ? (
          <div className="mt-2 space-y-1">
            {order.items.map((i, idx) => (
              <p key={idx} className="muted">{i.product} — {i.plan} × {i.quantity}</p>
            ))}
          </div>
        ) : order?.product && (
          <p className="muted mt-2">{order.product} — {order.plan}</p>
        )}
        {order?.order_number && <p className="muted mt-1 text-sm">Order <span className="font-mono font-semibold">#{order.order_number}</span></p>}
        {order?.code && <p className="mt-4 break-all select-all text-lg bg-[#080A10] p-4 rounded-lg" dir="ltr">{order.code}</p>}
      </div>
    </section>
  )
}
