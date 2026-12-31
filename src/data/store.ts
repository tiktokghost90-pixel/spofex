export type Plan = { id?: number; label: string; value: number; price: number | null; visible?: number }
export type Product = { id: string; name: string; about: string; image: string; plans: Plan[]; visible?: number; sort_order?: number; license_product?: string | null }

export const DEFAULT_SETTINGS = {
  site_name: 'SpoFex',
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
  site_bio: '',
  avatar_url: '',
}

const api = async (path: string, options?: RequestInit) => {
  const res = await fetch(path, options)
  const data = (await res.json().catch(() => ({}))) as any
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`)
  return data
}

const mapPlan = (pl: any): Plan => ({
  id: pl.id,
  label: pl.label,
  value: pl.duration_value ?? pl.value ?? 0,
  price: pl.price ?? (pl.price_cents != null ? pl.price_cents / 100 : null),
  visible: pl.visible,
})

const mapProduct = (p: any): Product => ({
  id: p.id,
  name: p.name,
  about: p.description ?? p.about ?? '',
  image: p.image_url ?? p.image ?? '',
  plans: (p.plans || []).map(mapPlan),
})

// Admin product mapping — MUST preserve `visible`/`sort_order` or hidden
// (soft-deleted) products render as active in the Admin Panel.
export const mapAdminProduct = (x: any): Product => ({
  id: x.id,
  name: x.name,
  about: x.about,
  image: x.image,
  license_product: x.license_product || null,
  visible: x.visible,
  sort_order: x.sort_order,
  plans: (x.plans || []).map((pl: any) => ({
    id: pl.id, label: pl.label, value: pl.value, price: pl.price,
    visible: pl.visible,
  })),
})

// ---------- Public API ----------

export const fetchProducts = async (): Promise<Product[]> => {
  const data = await api('/api/products')
  return (data.products || []).map(mapProduct)
}

export const fetchSettings = async (): Promise<any> => {
  const data = await api('/api/settings')
  return { ...DEFAULT_SETTINGS, ...(data.settings || {}) }
}

export const validateCoupon = async (code: string): Promise<{ valid: boolean; discount_percent?: number }> => {
  return api(`/api/coupons?code=${encodeURIComponent(code)}`)
}

export const createOrder = async (payload: {
  items?: { product_id: string; plan_id: number; quantity: number }[]
  product_id?: string
  plan_id?: number
  discord: string
  email?: string
  payment_method: string
  tx_id?: string
  coupon_code?: string
  amount?: number
  quantity?: number
  proof_url?: string
}): Promise<{ order_id: string; order_number?: string; order_token: string; amount: number; status: string }> => {
  return api('/api/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export const uploadProof = async (file: File): Promise<{ key: string }> => {
  const form = new FormData()
  form.append('file', file)
  const res = await fetch('/api/proof', { method: 'POST', body: form })
  const data = (await res.json().catch(() => ({}))) as any
  if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`)
  return data
}

export const checkMember = async (username: string): Promise<{ verified: boolean; error?: string; missing?: string[] }> => {
  const res = await fetch('/api/check-member', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username }),
  })
  const data = (await res.json().catch(() => ({}))) as any
  return { verified: !!data.verified, error: data.error, missing: data.missing }
}

export const fetchOrderStatus = async (token: string): Promise<any> => {
  return api(`/api/order-status?token=${encodeURIComponent(token)}`)
}

// ---------- Admin API ----------

export const getAdminToken = () => sessionStorage.getItem('admin_token') || ''
export const setAdminToken = (token: string) => sessionStorage.setItem('admin_token', token)
export const clearAdminToken = () => sessionStorage.removeItem('admin_token')

const adminApi = async (action: string, options?: RequestInit) => {
  const res = await fetch(`/api/admin/${action}`, {
    ...options,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${getAdminToken()}`,
      ...(options?.headers || {}),
    },
  })
  const data = (await res.json().catch(() => ({}))) as any
  if (res.status === 401) {
    clearAdminToken()
    throw new Error('unauthorized')
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`)
  return data
}

export const adminProducts = () => adminApi('products')
export const adminProductAction = (payload: any) =>
  adminApi('products', { method: 'POST', body: JSON.stringify(payload) })
export const adminPlanPrice = (plan_id: number, price_cents: number) =>
  adminApi('plans', { method: 'POST', body: JSON.stringify({ action: 'price', plan_id, price_cents }) })
export const adminAddPlan = (product_id: string, label: string, duration_value: number, price_cents: number) =>
  adminApi('plans', { method: 'POST', body: JSON.stringify({ action: 'add', product_id, label, duration_value, price_cents }) })
export const adminTogglePlan = (plan_id: number, visible: boolean) =>
  adminApi('plans', { method: 'POST', body: JSON.stringify({ action: 'toggle', plan_id, visible }) })
export const adminDeletePlan = (plan_id: number) =>
  adminApi('plans', { method: 'POST', body: JSON.stringify({ action: 'delete', plan_id }) })
export const adminRegisterCommands = () =>
  adminApi('commands', { method: 'POST', body: '{}' })
export const adminGrants = () => adminApi('grants')
export const adminRevokeGrant = (id: number) =>
  adminApi('grants', { method: 'POST', body: JSON.stringify({ id }) })
export const adminToggleGrant = (id: number) =>
  adminApi('grants', { method: 'POST', body: JSON.stringify({ id, grant_action: 'toggle' }) })
// adminSetStock removed — stock counters were cosmetic; keys are fulfilled on demand.
export const adminOrders = () => adminApi('orders')
export const adminOrderStatus = (id: string, status: string) =>
  adminApi('orders', { method: 'POST', body: JSON.stringify({ id, status }) })
export const adminOpenTicket = (id: string) =>
  adminApi('orders', { method: 'POST', body: JSON.stringify({ id, open_ticket: true }) })
export const adminFulfillLicense = (id: string) =>
  adminApi('orders', { method: 'POST', body: JSON.stringify({ id, fulfill_license: true }) })
export const adminResendDM = (id: string) =>
  adminApi('orders', { method: 'POST', body: JSON.stringify({ id, resend_dm: true }) })
export const adminRetryRevoke = (id: string) =>
  adminApi('orders', { method: 'POST', body: JSON.stringify({ id, retry_revoke: true }) })
export const adminLicenseCatalog = () => adminApi('license_catalog')
export const adminPostLicensePanel = () =>
  adminApi('license_panel', { method: 'POST', body: '{}' })
export const adminDiscordTest = (channelId?: string, postTest = false) =>
  adminApi('discord_test', { method: 'POST', body: JSON.stringify({ channel_id: channelId || undefined, post_test: postTest }) })
export const adminUploadOgImage = (dataUrl: string | null) =>
  adminApi('og_image', { method: 'POST', body: JSON.stringify({ image: dataUrl }) })
export const adminUploadAvatar = (dataUrl: string | null) =>
  adminApi('avatar_image', { method: 'POST', body: JSON.stringify({ image: dataUrl }) })
export const adminSettings = () => adminApi('settings')
export const adminSaveSettings = (settings: any) =>
  adminApi('settings', { method: 'POST', body: JSON.stringify({ settings }) })
export const adminCoupons = () => adminApi('coupons')
export const adminCouponAction = (payload: any) =>
  adminApi('coupons', { method: 'POST', body: JSON.stringify(payload) })
