import { useEffect, useState } from 'react'
import { getSettings } from './data/store'

export function useCatalog() {
  const [data, setData] = useState<any>(null)
  useEffect(() => {
    const settings = getSettings()
    setData({
      plans: [],
      binance: settings.binance_id,
      usdt: settings.usdt_address,
      network: settings.usdt_network,
      settings,
      products: []
    })
  }, [])
  return data
}

export function Checkout(_props: { catalog: any; product: string; months: number; planLabel: string; planPrice: number }) {
  // This component is now handled in App.tsx with the new checkout page
  return null
}

export function OrderStatus({ token }: { token: string }) {
  const [order, setOrder] = useState<{ status?: string; code?: string; error?: string } | null>(null)
  useEffect(() => {
    const orders = JSON.parse(localStorage.getItem('spofex_orders') || '[]')
    const found = orders.find((o: any) => o.token === token)
    if (found) {
      setOrder({ status: 'pending' })
    } else {
      setOrder({ error: 'not_found' })
    }
  }, [token])
  const labels: Record<string, string> = { pending: 'Pending', approved: 'Approved', rejected: 'Rejected' }
  return (
    <section className="wrap py-10">
      <p className="muted">Save this private link and do not share it.</p>
      <div className="panel mt-4 p-6">
        <p className="text-2xl font-bold">{!order ? 'Loading...' : order.status ? labels[order.status] : order.error}</p>
        {order?.code && <p className="mt-4 break-all select-all text-lg bg-[#080A10] p-4 rounded-lg" dir="ltr">{order.code}</p>}
      </div>
    </section>
  )
}
