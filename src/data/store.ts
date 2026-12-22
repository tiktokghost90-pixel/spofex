export type Plan = { label: string; value: number; price: number | null; stock: number }
export type Product = { id: string; name: string; about: string; image: string; plans: Plan[] }

export const DEFAULT_PRODUCTS: Product[] = [
  {
    id: 'spoofer',
    name: 'Spoofer',
    about: 'Premium spoofer software with advanced features and undetectable protection.',
    image: '',
    plans: [
      { label: '1 Week', value: 1, price: 5, stock: 50 },
      { label: '2 Weeks', value: 2, price: 10, stock: 30 },
      { label: '1 Month', value: 4, price: 20, stock: 20 },
      { label: 'Lifetime', value: 999, price: 50, stock: 10 },
    ]
  }
]

export const getProducts = (): Product[] => {
  const stored = localStorage.getItem('spofex_products')
  if (stored) return JSON.parse(stored)
  localStorage.setItem('spofex_products', JSON.stringify(DEFAULT_PRODUCTS))
  return DEFAULT_PRODUCTS
}

export const setProducts = (products: Product[]) => {
  localStorage.setItem('spofex_products', JSON.stringify(products))
}

export const getSettings = () => {
  const stored = localStorage.getItem('spofex_settings')
  if (stored) return JSON.parse(stored)
  const defaults = {
    discord_invite: '',
    discord_webhook: '',
    discord_username: '',
    admin_tag_name: '',
    accent_color: '#6366f1',
    other_payment_label: 'Other Payment',
    binance_id: '',
    usdt_address: '',
    usdt_network: 'TRC20',
    logo_url: '',
    binance_icon_url: '',
    usdt_icon_url: '',
    other_payment_icon_url: '',
    coupons: [] as { code: string; discount_percent: number; active: boolean }[]
  }
  localStorage.setItem('spofex_settings', JSON.stringify(defaults))
  return defaults
}

export const setSettings = (settings: any) => {
  localStorage.setItem('spofex_settings', JSON.stringify(settings))
}

export const processOrder = async (order: any) => {
  const settings = getSettings()
  const adminTag = settings.admin_tag_name
  console.log('📦 Processing order:', order)
  console.log('🔧 Settings:', settings)
  console.log('🏷️ Admin tag:', adminTag)
  
  if (settings.discord_webhook) {
    console.log('📤 Sending webhook to:', settings.discord_webhook)
    try {
      const body: any = {
        embeds: [{
          title: '🛒 New Order - SPOFEX',
          color: 99,
          fields: [
            { name: 'Product', value: order.product, inline: true },
            { name: 'Plan', value: order.plan, inline: true },
            { name: 'Price', value: `$${order.price}`, inline: true },
            { name: 'Discounted Price', value: order.discounted_price ? `$${order.discounted_price}` : 'N/A', inline: true },
            { name: 'Coupon Used', value: order.coupon_code || 'None', inline: true },
            { name: 'Customer Discord', value: order.discord, inline: true },
            { name: 'Support Contact', value: settings.discord_username || 'Check server', inline: true },
            { name: 'Payment Method', value: order.method, inline: true },
            { name: 'Transaction ID', value: order.txid || 'N/A', inline: false },
          ],
          timestamp: new Date().toISOString()
        }]
      }
      
      // Only add tag if admin_tag_name is set
      if (adminTag) {
        body.content = `<@${adminTag}> 🆕 New order received!`
      }
      
      const response = await fetch(settings.discord_webhook, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      })
      console.log('✅ Webhook response:', response.status)
      const data = await response.text()
      console.log('📄 Webhook response body:', data)
    } catch (error) {
      console.error('❌ Webhook error:', error)
    }
  } else {
    console.log('⚠️ No webhook URL configured')
  }
}

export const validateCoupon = (code: string): { valid: boolean; discount: number } => {
  const settings = getSettings()
  const coupon = settings.coupons?.find((c: any) => c.code === code && c.active)
  if (coupon) {
    return { valid: true, discount: coupon.discount_percent }
  }
  return { valid: false, discount: 0 }
}

export const addCoupon = (code: string, discount: number) => {
  const settings = getSettings()
  const coupons = settings.coupons || []
  const existing = coupons.find((c: any) => c.code === code)
  if (existing) {
    return false // Coupon already exists
  }
  coupons.push({ code, discount_percent: discount, active: true })
  settings.coupons = coupons
  setSettings(settings)
  return true
}

export const toggleCoupon = (code: string) => {
  const settings = getSettings()
  const coupons = settings.coupons || []
  const coupon = coupons.find((c: any) => c.code === code)
  if (coupon) {
    coupon.active = !coupon.active
    settings.coupons = coupons
    setSettings(settings)
  }
}

export const deleteCoupon = (code: string) => {
  const settings = getSettings()
  const coupons = settings.coupons || []
  const filtered = coupons.filter((c: any) => c.code !== code)
  settings.coupons = filtered
  setSettings(settings)
}

export const T = {
  title: 'Premium Software Store',
  sub: 'Get access to premium software and tools instantly.',
  browse: 'Browse Products',
  soon: 'Coming Soon',
  inStock: 'In Stock',
  out: 'Out of Stock',
  buy: 'Buy Now',
  empty: 'No plans available right now.',
  back: 'Back',
  note: 'Premium software store. Instant delivery after payment.'
}
