import { useEffect, useState, type FormEvent } from 'react'
import {
  getAdminToken, setAdminToken, clearAdminToken,
  adminProducts, adminProductAction, adminPlanPrice,
  adminAddPlan, adminTogglePlan, adminDeletePlan,
  adminGrants, adminRevokeGrant, adminToggleGrant, adminRegisterCommands,
  adminOrders, adminOrderStatus, adminOpenTicket, adminFulfillLicense, adminResendDM, adminRetryRevoke, adminPostLicensePanel, adminDiscordTest, adminUploadOgImage, adminUploadAvatar, adminSettings, adminSaveSettings,
  adminCoupons, adminCouponAction, adminLicenseCatalog, mapAdminProduct,
  type Product,
} from './data/store'

export function Admin({ onChanged }: { onChanged: () => void }) {
  const [token, setToken] = useState('')
  const [loggedIn, setLoggedIn] = useState(!!getAdminToken())
  const [msg, setMsg] = useState('')
  const [tab, setTab] = useState<'products' | 'settings' | 'orders' | 'coupons' | 'grants'>('products')
  const [products, setProductsState] = useState<Product[]>([])
  const [settings, setSettingsState] = useState<any>({})
  const [orders, setOrders] = useState<any[]>([])
  const [coupons, setCoupons] = useState<any[]>([])
  const [grants, setGrants] = useState<any[]>([])
  const [botStatus, setBotStatus] = useState<any>(null)
  const [discordTest, setDiscordTest] = useState<any>(null)
  const [discordTesting, setDiscordTesting] = useState(false)
  const [ogTitle, setOgTitle] = useState('')
  const [ogDesc, setOgDesc] = useState('')
  const [ogPending, setOgPending] = useState<{ name: string; url: string; dataUrl: string } | null>(null)
  const [ogUploading, setOgUploading] = useState(false)
  const [ogImgVersion, setOgImgVersion] = useState(0)
  const [avatarPending, setAvatarPending] = useState<{ name: string; url: string; dataUrl: string } | null>(null)
  const [avatarUploading, setAvatarUploading] = useState(false)
  const [avatarVersion, setAvatarVersion] = useState(0)
  const [orderFilter, setOrderFilter] = useState<'all' | 'today' | 'week'>('all')
  const [grantFilter, setGrantFilter] = useState<'all' | 'active' | 'inactive' | 'ended' | 'revoked'>('all')
  const [productFilter, setProductFilter] = useState<'all' | 'active' | 'hidden'>('all')
  const [newCouponCode, setNewCouponCode] = useState('')
  const [newCouponDiscount, setNewCouponDiscount] = useState('')
  const [licenseCatalog, setLicenseCatalog] = useState<{ id: string; types: number }[]>([])

  const loadAll = async () => {
    try {
      const [p, s, o, c, g, lc] = await Promise.all([
        adminProducts(), adminSettings(), adminOrders(), adminCoupons(), adminGrants(),
        adminLicenseCatalog().catch(() => ({ products: [] })),
      ])
      setLicenseCatalog(lc.products || [])
      setProductsState((p.products || []).map(mapAdminProduct))
      setSettingsState(s.settings || {})
      setBotStatus(s.bot_status || null)
      setOrders(o.orders || [])
      setCoupons(c.coupons || [])
      setGrants(g.grants || [])
    } catch (e: any) {
      if (e.message === 'unauthorized') {
        setLoggedIn(false)
        setMsg('Session expired. Please log in again.')
      } else {
        setMsg('Failed to load admin data: ' + e.message)
      }
    }
  }

  useEffect(() => {
    setOgTitle(settings.og_title || '')
    setOgDesc(settings.og_description || '')
  }, [settings])

  useEffect(() => {
    if (loggedIn) loadAll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loggedIn])

  const login = async () => {
    if (!token) { setMsg('Enter your admin token'); return }
    setAdminToken(token)
    try {
      await adminOrders()
      setLoggedIn(true)
      setMsg('Welcome back!')
    } catch (e: any) {
      clearAdminToken()
      setMsg(e.message === 'unauthorized' ? 'Invalid admin token' : 'Login failed')
    }
  }

  const refresh = async () => { await loadAll(); onChanged() }

  const saveSettings = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const formData = new FormData(e.currentTarget)
    const newSettings = {
      ...settings,
      site_name: formData.get('site_name') as string,
      discord_invite: formData.get('discord_invite') as string,
      discord_username: formData.get('discord_username') as string,
      admin_tag_name: formData.get('admin_tag_name') as string,
      accent_color: formData.get('accent_color') as string,
      other_payment_label: formData.get('other_payment_label') as string,
      binance_id: formData.get('binance_id') as string,
      usdt_address: formData.get('usdt_address') as string,
      usdt_network: formData.get('usdt_network') as string,
      logo_url: formData.get('logo_url') as string,
      binance_icon_url: formData.get('binance_icon_url') as string,
      usdt_icon_url: formData.get('usdt_icon_url') as string,
      other_payment_icon_url: formData.get('other_payment_icon_url') as string,
      discord_guild_id: formData.get('discord_guild_id') as string,
      discord_orders_channel_id: formData.get('discord_orders_channel_id') as string,
      discord_admin_role_id: formData.get('discord_admin_role_id') as string,
      discord_ticket_category_id: formData.get('discord_ticket_category_id') as string,
      discord_subscription_role_id: formData.get('discord_subscription_role_id') as string,
      license_center_channel_id: formData.get('license_center_channel_id') as string,
      discord_audit_channel_id: formData.get('discord_audit_channel_id') as string,
      og_title: formData.get('og_title') as string,
      og_description: formData.get('og_description') as string,
      site_bio: formData.get('site_bio') as string,
      require_server_member: formData.get('require_server_member') ? '1' : '0',
      auto_create_ticket: formData.get('auto_create_ticket') ? '1' : '0',
      auto_grant_role: formData.get('auto_grant_role') ? '1' : '0',
    }
    try {
      await adminSaveSettings(newSettings)
      setSettingsState(newSettings)
      setMsg('Settings saved successfully!')
      onChanged()
    } catch (e: any) {
      setMsg('Failed to save settings: ' + e.message)
    }
  }

  const addProduct = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const formData = new FormData(e.currentTarget)
    try {
      await adminProductAction({
        action: 'create',
        id: formData.get('product_id'),
        name: formData.get('product_name'),
        about: formData.get('product_about'),
        image: formData.get('product_image'),
        license_product: formData.get('license_product'),
      })
      setMsg('Product added successfully!')
      await refresh()
      e.currentTarget.reset()
    } catch (e: any) {
      setMsg('Failed: ' + e.message)
    }
  }

  const editProduct = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const formData = new FormData(e.currentTarget)
    try {
      await adminProductAction({
        action: 'update',
        id: formData.get('product_id'),
        name: formData.get('product_name'),
        about: formData.get('product_about'),
        image: formData.get('product_image'),
        license_product: formData.get('license_product'),
      })
      setMsg('Product updated successfully!')
      await refresh()
    } catch (e: any) {
      setMsg('Failed: ' + e.message)
    }
  }

  const updatePlanPrice = async (planId: number | undefined, price: number) => {
    if (!planId) return
    try {
      await adminPlanPrice(planId, Math.round(price * 100))
      setMsg('Price updated!')
      await refresh()
    } catch (e: any) {
      setMsg('Failed: ' + e.message)
    }
  }

  const togglePlan = async (planId: number | undefined, visible: boolean) => {
    if (!planId) return
    try {
      await adminTogglePlan(planId, visible)
      setMsg(visible ? 'Plan enabled!' : 'Plan disabled!')
      await refresh()
    } catch (e: any) {
      setMsg('Failed: ' + e.message)
    }
  }

  const addPlan = async (productId: string) => {
    const label = window.prompt('Plan name (e.g. 1 Week, 2 Weeks, 1 Month, Lifetime, One Time Use):')
    if (!label) return
    const price = parseFloat(window.prompt('Price ($):') || '0') || 0
    try {
      await adminAddPlan(productId, label, 0, Math.round(price * 100))
      setMsg('Plan added!')
      await refresh()
    } catch (e: any) {
      setMsg('Failed: ' + e.message)
    }
  }

  const [registering, setRegistering] = useState(false)

  const registerCommands = async () => {
    setRegistering(true)
    setMsg('')
    try {
      const res = await adminRegisterCommands()
      const names = Array.isArray(res.response) ? res.response.map((c: any) => `/${c.name}`).join(', ') : ''
      setMsg(`Commands registered to your server${names ? ': ' + names : ''}`)
    } catch (e: any) {
      setMsg('Registration failed: ' + e.message)
    } finally {
      setRegistering(false)
    }
  }

  const toggleGrant = async (g: any) => {
    const activating = !!g.disabled
    if (!activating && !confirm(`Remove activation for ${g.discord_user || g.member_id}'s ${g.product || ''} — ${g.plan || ''}? The role is removed unless another active grant needs it.`)) return
    try {
      await adminToggleGrant(g.id)
      setMsg(activating ? 'Activated — role restored' : 'Removed activation — grant is now Inactive')
      await refresh()
    } catch (e: any) {
      setMsg('Failed: ' + e.message)
    }
  }

  const revokeGrant = async (id: number) => {
    if (!confirm('Revoke this access and remove the role?')) return
    try {
      await adminRevokeGrant(id)
      setMsg('Grant revoked!')
      await refresh()
    } catch (e: any) {
      setMsg('Failed: ' + e.message)
    }
  }

  const removePlan = async (planId: number | undefined, label: string) => {
    if (!planId) return
    if (!confirm(`Delete plan "${label}"? Plans with orders cannot be deleted — disable it instead.`)) return
    try {
      await adminDeletePlan(planId)
      setMsg('Plan deleted!')
      await refresh()
    } catch (e: any) {
      setMsg(e.message)
    }
  }

  const deleteProduct = async (id: string) => {
    if (!confirm('Delete this product? Products with orders or grants are hidden instead of deleted.')) return
    try {
      const res: any = await adminProductAction({ action: 'delete', id })
      setMsg(res?.hidden ? 'Product has orders/grants — hidden from the store (Restore to bring back)' : 'Product deleted!')
      await refresh()
    } catch (e: any) {
      setMsg('Failed: ' + e.message)
    }
  }

  const restoreProduct = async (id: string) => {
    try {
      await adminProductAction({ action: 'restore', id })
      setMsg('Product restored!')
      await refresh()
    } catch (e: any) {
      setMsg('Failed: ' + e.message)
    }
  }

  const updateSortOrder = async (p: any, value: string) => {
    const n = Math.floor(Number(value))
    if (!Number.isFinite(n) || n === (p.sort_order ?? 0)) return
    try {
      await adminProductAction({ action: 'update', id: p.id, name: p.name, about: p.about, image: p.image, sort_order: n })
      setMsg('Product order updated')
      await refresh()
    } catch (e: any) {
      setMsg('Failed: ' + e.message)
    }
  }

  const openTicket = async (id: string) => {
    try {
      const res = await adminOpenTicket(id)
      const url = `https://discord.com/channels/${res.guild_id}/${res.channel_id}`
      window.open(url, '_blank')
      setMsg(res.existing ? 'Ticket already exists — opened it' : 'Ticket created — opened it')
    } catch (e: any) {
      setMsg('Failed to open ticket: ' + e.message)
    }
  }

  const setOrderStatus = async (id: string, status: string) => {
    try {
      await adminOrderStatus(id, status)
      setMsg(`Order marked as ${status}`)
      await loadAll()
    } catch (e: any) {
      setMsg('Failed: ' + e.message)
    }
  }

  const fulfillLicense = async (id: string) => {
    try {
      const res = await adminFulfillLicense(id)
      setMsg(res.success
        ? `License fulfilled (${res.license_status})`
        : `Fulfillment failed: ${(res.errors || []).join('; ') || 'unknown error'}`)
      await loadAll()
    } catch (e: any) {
      setMsg('Failed: ' + e.message)
    }
  }

  const resendDM = async (id: string) => {
    try {
      const res = await adminResendDM(id)
      setMsg(res.success ? 'License DM re-sent' : `DM failed: ${res.error || 'unknown'}`)
    } catch (e: any) {
      setMsg('Failed: ' + e.message)
    }
  }

  const retryRevoke = async (id: string) => {
    try {
      const res = await adminRetryRevoke(id)
      setMsg(res.success
        ? `Revocation ${res.revoke_status || 'processed'}`
        : `Revoke failed: ${res.error || 'unknown'}`)
      await loadAll()
    } catch (e: any) {
      setMsg('Failed: ' + e.message)
    }
  }

  const handleAddCoupon = async (e: FormEvent) => {
    e.preventDefault()
    if (!newCouponCode || !newCouponDiscount) {
      setMsg('Please fill in all fields')
      return
    }
    try {
      await adminCouponAction({ action: 'add', code: newCouponCode, discount_percent: parseFloat(newCouponDiscount) })
      setMsg('Coupon added successfully!')
      setNewCouponCode('')
      setNewCouponDiscount('')
      await loadAll()
    } catch (e: any) {
      setMsg(e.message)
    }
  }

  const couponAction = async (action: string, code: string) => {
    try {
      await adminCouponAction({ action, code })
      await loadAll()
    } catch (e: any) {
      setMsg(e.message)
    }
  }

  const getFilteredOrders = () => {
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)

    return orders.filter((order: any) => {
      const orderDate = new Date(order.date)
      if (orderFilter === 'today') return orderDate >= today
      if (orderFilter === 'week') return orderDate >= weekAgo
      return true
    })
  }

  const getTotalRevenue = () => {
    return getFilteredOrders().reduce((sum: number, order: any) => sum + (order.price || 0), 0)
  }

  if (!loggedIn) {
    return (
      <div className="min-h-svh flex items-center justify-center p-4" style={{ background: 'linear-gradient(135deg, var(--bg-dark) 0%, var(--bg-navy) 100%)' }}>
        <div className="panel p-8 w-full max-w-md pulse-glow">
          <h1 className="text-2xl font-bold mb-6 text-center text-gradient">RobRun Admin Login</h1>
          <div className="space-y-4">
            <input type="password" className="field" placeholder="Admin token" value={token} onChange={(e) => setToken(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && login()} />
            <button className="btn w-full py-3 font-semibold" onClick={login}>Login</button>
            <p role="status" className="text-center text-sm">{msg}</p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-svh" style={{ background: 'linear-gradient(135deg, var(--bg-dark) 0%, var(--bg-navy) 100%)' }}>
      <header className="wrap flex items-center justify-between py-4 border-b border-[var(--border)]">
        <a href="#" className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-[var(--primary)] to-[var(--secondary)] flex items-center justify-center font-bold text-xl text-white shadow-lg shadow-[var(--primary)]/30">
            R
          </div>
          <span className="text-xl font-bold text-gradient tracking-wider">RobRun Admin</span>
        </a>
        <button className="muted hover:text-white text-sm" onClick={() => { clearAdminToken(); setLoggedIn(false) }}>Logout</button>
      </header>
      <main className="wrap py-8">
        <div className="flex gap-2 mb-6 flex-wrap">
          <button className={`btn py-2 px-4 text-sm ${tab === 'products' ? '' : 'btn-outline'}`} onClick={() => setTab('products')}>Products</button>
          <button className={`btn py-2 px-4 text-sm ${tab === 'settings' ? '' : 'btn-outline'}`} onClick={() => setTab('settings')}>Settings</button>
          <button className={`btn py-2 px-4 text-sm ${tab === 'coupons' ? '' : 'btn-outline'}`} onClick={() => setTab('coupons')}>Coupons</button>
          <button className={`btn py-2 px-4 text-sm ${tab === 'orders' ? '' : 'btn-outline'}`} onClick={() => setTab('orders')}>Orders</button>
          <button className={`btn py-2 px-4 text-sm ${tab === 'grants' ? '' : 'btn-outline'}`} onClick={() => setTab('grants')}>Grants</button>
        </div>
        <p role="status" className="mb-4 text-green-400 text-sm">{msg}</p>
        
        {tab === 'products' && (
          <div className="space-y-6">
            <form onSubmit={addProduct} className="panel p-6 space-y-4">
              <h2 className="text-xl font-bold">Add New Product</h2>
              <div className="grid md:grid-cols-2 gap-4">
                <input name="product_id" className="field" placeholder="Product ID (e.g., spoofer)" required />
                <input name="product_name" className="field" placeholder="Product name" required />
                <input name="product_about" className="field" placeholder="Description" required />
                <input name="product_image" className="field" placeholder="Image URL" />
                <div>
                  <label className="block mb-2 text-sm font-medium">Launcher License / Entitlement</label>
                  <select name="license_product" className="field" required defaultValue="">
                    <option value="" disabled>Select license…</option>
                    {licenseCatalog.map((c) => (
                      <option key={c.id} value={c.id}>{c.id[0].toUpperCase() + c.id.slice(1)} ({c.types} type{c.types === 1 ? '' : 's'})</option>
                    ))}
                    {!licenseCatalog.length && <option value="" disabled>License catalog unavailable</option>}
                  </select>
                  <p className="text-xs muted mt-1">Which Launcher license this product activates. Duration is set per-plan below.</p>
                </div>
              </div>
              <button className="btn py-3 font-semibold">Add Product</button>
            </form>
            
            <div className="space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <h2 className="text-xl font-bold">Products ({products.filter((p) => productFilter === 'all' || (productFilter === 'hidden') === (p.visible === 0)).length})</h2>
                <div className="flex gap-2">
                  {(['all', 'active', 'hidden'] as const).map((f) => (
                    <button key={f} type="button" onClick={() => setProductFilter(f)}
                      className={`text-xs px-3 py-1.5 rounded-lg border border-[var(--border)] ${productFilter === f ? 'bg-[var(--accent,#6366f1)] text-white' : 'muted hover:text-white'}`}>
                      {f === 'all' ? 'All' : f === 'active' ? 'Active' : 'Hidden'}
                    </button>
                  ))}
                </div>
              </div>
              {products
                .filter((p) => productFilter === 'all' || (productFilter === 'hidden') === (p.visible === 0))
                .map((p) => (
                <form key={p.id} onSubmit={editProduct} className={`panel p-5 space-y-4 ${p.visible === 0 ? 'opacity-60' : ''}`}>
                  <div className="flex justify-between items-start">
                    <div className="flex items-center gap-3">
                      <h3 className="text-lg font-bold">{p.name}</h3>
                      {p.visible === 0 && <span className="text-xs font-semibold px-2 py-1 rounded bg-red-500/20 text-red-400">Hidden</span>}
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="text-xs muted">Order</label>
                      <input
                        type="number"
                        className="field text-sm py-1 px-2 w-16"
                        defaultValue={p.sort_order ?? 0}
                        onBlur={(e) => updateSortOrder(p, e.target.value)}
                        title="Lower number = shown first on the store"
                      />
                      {p.visible === 0 ? (
                        <button type="button" className="text-xs text-green-400 hover:underline px-3 py-1 border border-[var(--border)] rounded-lg" onClick={() => restoreProduct(p.id)}>Restore</button>
                      ) : (
                        <button type="button" className="muted hover:text-red-400 text-sm px-3 py-1 border border-[var(--border)] rounded-lg" onClick={() => deleteProduct(p.id)}>Delete</button>
                      )}
                    </div>
                  </div>
                  <input name="product_id" className="field" defaultValue={p.id} readOnly />
                  <input name="product_name" className="field" placeholder="Product name" defaultValue={p.name} />
                  <input name="product_about" className="field" placeholder="Description" defaultValue={p.about} />
                  <input name="product_image" className="field" placeholder="Image URL" defaultValue={p.image} />
                  <div>
                    <label className="block mb-2 text-sm font-medium">Launcher License / Entitlement</label>
                    <select name="license_product" className="field" defaultValue={p.license_product || ''}>
                      <option value="">— Unassigned —</option>
                      {licenseCatalog.map((c) => (
                        <option key={c.id} value={c.id}>{c.id[0].toUpperCase() + c.id.slice(1)} ({c.types} type{c.types === 1 ? '' : 's'})</option>
                      ))}
                      {p.license_product && !licenseCatalog.some((c) => c.id === p.license_product) && (
                        <option value={p.license_product}>{p.license_product} (current)</option>
                      )}
                    </select>
                    {!p.license_product && <p className="text-xs text-yellow-400 mt-1">⚠ No license assigned — purchases of this product will fail until one is set.</p>}
                  </div>
                  {p.image && (
                    <div className="mt-2">
                      <p className="muted text-xs mb-2">Preview:</p>
                      <img src={p.image} alt={p.name} className="w-20 h-14 object-cover rounded-lg" />
                    </div>
                  )}
                  <div className="space-y-2 pt-4 border-t border-[var(--border)]">
                    <div className="flex justify-between items-center mb-3">
                      <h4 className="font-semibold text-sm">Plans</h4>
                      <button type="button" className="text-xs btn btn-outline py-1 px-3" onClick={() => addPlan(p.id)}>+ Add Plan</button>
                    </div>
                    {p.plans.map((plan, idx) => {
                      const isOn = plan.visible !== 0
                      return (
                      <div key={idx} className={`grid grid-cols-[1fr_auto_auto_auto_auto] gap-2 items-end ${isOn ? '' : 'opacity-50'}`}>
                        <div className="p-2 bg-[var(--bg-dark)] rounded-lg border border-[var(--border)]">
                          <p className="muted text-xs mb-1">Plan</p>
                          <p className="font-medium text-sm">{plan.label}</p>
                        </div>
                        <div>
                          <label className="block text-xs muted mb-1">Price ($)</label>
                          <input 
                            type="number" step="0.01" className="field text-sm py-2 w-24" 
                            defaultValue={plan.price || 0} 
                            onBlur={(e) => updatePlanPrice(plan.id, parseFloat(e.target.value) || 0)} 
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => togglePlan(plan.id, !isOn)}
                          className={`px-3 py-2 text-xs font-semibold rounded-lg border transition-colors ${isOn ? 'border-green-500/50 text-green-400' : 'border-red-500/50 text-red-400'}`}
                          title={isOn ? 'Plan is ON — click to hide it from the store' : 'Plan is OFF — click to show it'}
                        >
                          {isOn ? 'ON' : 'OFF'}
                        </button>
                        <button
                          type="button"
                          className="px-2 py-2 text-xs muted hover:text-red-400"
                          onClick={() => removePlan(plan.id, plan.label)}
                          title="Delete plan"
                        >×</button>
                      </div>
                      )
                    })}
                  </div>
                  <button className="btn py-2" value="edit_product">Update Product</button>
                </form>
              ))}
            </div>
          </div>
        )}
        
        {tab === 'settings' && (
          <form onSubmit={saveSettings} className="panel p-6 space-y-4 max-w-3xl">
            <h2 className="text-xl font-bold">Site Settings</h2>
            <div className="grid md:grid-cols-2 gap-4">
              <div>
                <label className="block mb-2 text-sm font-medium">Site Name</label>
                <input name="site_name" className="field" placeholder="SpoFex" defaultValue={settings.site_name || 'SpoFex'} />
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Discord Invite URL</label>
                <input name="discord_invite" className="field" placeholder="https://discord.gg/..." defaultValue={settings.discord_invite || ''} />
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Discord Username</label>
                <input name="discord_username" className="field" placeholder="Your Discord username" defaultValue={settings.discord_username || ''} />
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Admin Discord Username</label>
                <input name="admin_tag_name" className="field" placeholder="e.g., frank.klop" defaultValue={settings.admin_tag_name || ''} />
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Logo URL</label>
                <input name="logo_url" className="field" placeholder="https://..." defaultValue={settings.logo_url || ''} />
                {settings.logo_url && (
                  <div className="mt-2">
                    <p className="muted text-xs mb-2">Preview:</p>
                    <img src={settings.logo_url} alt="Logo" className="w-12 h-12 object-contain rounded-lg" />
                  </div>
                )}
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Accent Color</label>
                <div className="flex gap-2">
                  <input name="accent_color" className="field flex-1" placeholder="#6366f1" defaultValue={settings.accent_color || '#6366f1'} />
                  <div className="w-12 h-10 rounded-lg border border-[var(--border)]" style={{ backgroundColor: settings.accent_color || '#6366f1' }} />
                </div>
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Other Payment Label</label>
                <input name="other_payment_label" className="field" placeholder="Other payment" defaultValue={settings.other_payment_label || 'Other payment'} />
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Binance Pay ID</label>
                <input name="binance_id" className="field" placeholder="Your Binance Pay ID" defaultValue={settings.binance_id || ''} />
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">USDT Address</label>
                <input name="usdt_address" className="field" placeholder="Your USDT address" defaultValue={settings.usdt_address || ''} />
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">USDT Network</label>
                <select name="usdt_network" className="field" defaultValue={settings.usdt_network || 'TRC20'}>
                  <option value="TRC20">TRC20</option>
                  <option value="ERC20">ERC20</option>
                  <option value="BEP20">BEP20</option>
                </select>
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Binance Pay Icon URL</label>
                <input name="binance_icon_url" className="field" placeholder="https://..." defaultValue={settings.binance_icon_url || ''} />
                {settings.binance_icon_url && (
                  <div className="mt-2">
                    <p className="muted text-xs mb-2">Preview:</p>
                    <img src={settings.binance_icon_url} alt="Binance" className="w-8 h-8 object-contain rounded-lg" />
                  </div>
                )}
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">USDT Icon URL</label>
                <input name="usdt_icon_url" className="field" placeholder="https://..." defaultValue={settings.usdt_icon_url || ''} />
                {settings.usdt_icon_url && (
                  <div className="mt-2">
                    <p className="muted text-xs mb-2">Preview:</p>
                    <img src={settings.usdt_icon_url} alt="USDT" className="w-8 h-8 object-contain rounded-lg" />
                  </div>
                )}
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Other Payment Icon URL</label>
                <input name="other_payment_icon_url" className="field" placeholder="https://..." defaultValue={settings.other_payment_icon_url || ''} />
                {settings.other_payment_icon_url && (
                  <div className="mt-2">
                    <p className="muted text-xs mb-2">Preview:</p>
                    <img src={settings.other_payment_icon_url} alt="Other Payment" className="w-8 h-8 object-contain rounded-lg" />
                  </div>
                )}
              </div>
            </div>

            <h3 className="text-lg font-bold pt-4 border-t border-[var(--border)]">Discord Bot</h3>
            {botStatus && (() => {
              const labels: Record<string, string> = {
                guild_id: 'Server (Guild) ID',
                orders_channel: 'Orders Channel ID',
                admin_role: 'Admin Role ID',
                ticket_category: 'Ticket Category ID',
                subscription_role: 'Subscription Role ID',
                bot_token: 'DISCORD_BOT_TOKEN secret',
                public_key: 'DISCORD_PUBLIC_KEY secret',
                application_id: 'DISCORD_APPLICATION_ID secret',
              }
              const missing = Object.entries(labels).filter(([k]) => !botStatus[k]).map(([, v]) => v)
              if (!missing.length) return <p className="text-green-400 text-sm font-semibold">✓ Bot fully configured</p>
              return (
                <div className="panel p-4 border-yellow-500/40 space-y-1">
                  <p className="font-semibold text-yellow-400">Bot not fully configured — missing:</p>
                  <ul className="text-sm muted list-disc list-inside">
                    {missing.map((m) => <li key={m}>{m}</li>)}
                  </ul>
                </div>
              )
            })()}
            <div className="grid md:grid-cols-2 gap-4">
              <div>
                <label className="block mb-2 text-sm font-medium">Server (Guild) ID</label>
                <input name="discord_guild_id" className="field" placeholder="123456789012345678" defaultValue={settings.discord_guild_id || ''} />
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Orders Channel ID</label>
                <input name="discord_orders_channel_id" className="field" placeholder="Channel ID for new orders" defaultValue={settings.discord_orders_channel_id || ''} />
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Admin Role ID</label>
                <input name="discord_admin_role_id" className="field" placeholder="Role allowed to accept/reject" defaultValue={settings.discord_admin_role_id || ''} />
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Ticket Category ID</label>
                <input name="discord_ticket_category_id" className="field" placeholder="Category for auto tickets" defaultValue={settings.discord_ticket_category_id || ''} />
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Subscription Role ID</label>
                <input name="discord_subscription_role_id" className="field" placeholder="Role given for any active grant" defaultValue={settings.discord_subscription_role_id || ''} />
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">License Center Channel ID</label>
                <input name="license_center_channel_id" className="field" placeholder="Channel where the License Center panel is posted" defaultValue={settings.license_center_channel_id || ''} />
                <p className="text-xs muted mt-1">Paste the channel ID (right-click channel → Copy Channel ID). Separate from the Orders Channel and the release channel.</p>
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Audit Log Channel ID</label>
                <input name="discord_audit_channel_id" className="field" placeholder="Private channel for admin action logs" defaultValue={settings.discord_audit_channel_id || ''} />
                <p className="text-xs muted mt-1">Admin actions (approvals, grants, revocations, releases) are posted here. Leave empty to disable. License keys are never sent.</p>
              </div>
              <label className="flex items-center gap-3 p-3 rounded-lg border border-[var(--border)]">
                <input type="checkbox" name="require_server_member" defaultChecked={settings.require_server_member === '1' || settings.require_server_member === 'true'} className="w-4 h-4" />
                <span className="text-sm">Require server membership at checkout</span>
              </label>
              <label className="flex items-center gap-3 p-3 rounded-lg border border-[var(--border)]">
                <input type="checkbox" name="auto_create_ticket" defaultChecked={settings.auto_create_ticket === '1' || settings.auto_create_ticket === 'true'} className="w-4 h-4" />
                <span className="text-sm">Auto-create ticket on approval</span>
              </label>
              <div className="md:col-span-2 space-y-2">
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn btn-outline py-2 px-4 text-sm" onClick={async () => {
                    try {
                      const res = await adminPostLicensePanel()
                      setMsg(res?.success ? `License Center panel posted/updated in channel ${res.channel_id || ''}` : 'Failed: ' + (res?.error || 'unknown'))
                    } catch (e: any) { setMsg('Failed: ' + e.message) }
                  }}>Post / update License Center panel</button>
                  <button type="button" className="btn btn-outline py-2 px-4 text-sm" disabled={discordTesting} onClick={async () => {
                    setDiscordTesting(true); setDiscordTest(null)
                    try {
                      const channelId = (document.querySelector('input[name="license_center_channel_id"]') as HTMLInputElement)?.value || undefined
                      setDiscordTest(await adminDiscordTest(channelId, false))
                    } catch (e: any) { setDiscordTest({ ok: false, message: e.message }) }
                    finally { setDiscordTesting(false) }
                  }}>{discordTesting ? 'Testing…' : 'Verify Channel Permissions'}</button>
                  <button type="button" className="btn btn-outline py-2 px-4 text-sm" disabled={discordTesting} onClick={async () => {
                    setDiscordTesting(true); setDiscordTest(null)
                    try {
                      const channelId = (document.querySelector('input[name="license_center_channel_id"]') as HTMLInputElement)?.value || undefined
                      setDiscordTest(await adminDiscordTest(channelId, true))
                    } catch (e: any) { setDiscordTest({ ok: false, message: e.message }) }
                    finally { setDiscordTesting(false) }
                  }}>{discordTesting ? 'Testing…' : 'Test Bot Access'}</button>
                </div>
                {discordTest && (
                  <div className={`panel p-3 text-sm ${discordTest.ok ? 'border-green-500/40' : 'border-red-500/40'}`}>
                    <p className={`font-semibold ${discordTest.ok ? 'text-green-400' : 'text-red-400'}`}>
                      {discordTest.ok ? '✓ PASS' : '✗ FAIL'} — {discordTest.stage === 'ok' ? 'bot can post in this channel' : (discordTest.message || discordTest.error || 'access check failed')}
                    </p>
                    <div className="muted text-xs mt-1 space-y-0.5">
                      {discordTest.channel_name && <p>Channel: #{discordTest.channel_name} (type {discordTest.channel_type}, id {discordTest.channel_id})</p>}
                      {discordTest.bot_user_id && <p>Bot user: {discordTest.bot_user_id} · Guild: {discordTest.guild_id}</p>}
                      {discordTest.effective_permissions && <p>Effective permissions: {discordTest.effective_permissions}</p>}
                      {discordTest.missing_permissions?.length ? <p className="text-red-400">Missing: {discordTest.missing_permissions.join(', ')}</p> : null}
                      {(discordTest.discord_code || discordTest.discord_status) && <p>Discord API: {discordTest.discord_status ? `HTTP ${discordTest.discord_status}` : ''}{discordTest.discord_code ? ` code ${discordTest.discord_code}` : ''}</p>}
                      {discordTest.post_test && (
                        <p className={discordTest.post_test.ok ? 'text-green-400' : 'text-red-400'}>
                          Test post: {discordTest.post_test.ok ? `sent${discordTest.post_test.deleted ? ' + auto-deleted' : ''}` : `failed — ${discordTest.post_test.error || ''}`}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
              <label className="flex items-center gap-3 p-3 rounded-lg border border-[var(--border)]">
                <input type="checkbox" name="auto_grant_role" defaultChecked={settings.auto_grant_role === '1' || settings.auto_grant_role === 'true'} className="w-4 h-4" />
                <span className="text-sm">Auto-grant plan role on order accept (verified members)</span>
              </label>
            </div>
            <button
              type="button"
              className="btn btn-secondary py-3 font-semibold"
              onClick={registerCommands}
              disabled={registering}
            >
              {registering ? 'Registering...' : 'Register /giveaccess to my server'}
            </button>
            <p className="muted text-xs">Registers the slash command directly to your server (appears instantly). Requires Server ID, DISCORD_APPLICATION_ID and DISCORD_BOT_TOKEN.</p>

            <h3 className="text-lg font-bold pt-4 border-t border-[var(--border)]">Website Profile</h3>
            <p className="muted text-xs">Your public bio and profile picture shown on the store homepage. Bio saves with <b>Save Settings</b>; the picture uploads immediately and can be replaced or removed at any time.</p>
            <div>
              <label className="block mb-2 text-sm font-medium">Website Bio</label>
              <textarea
                name="site_bio"
                rows={4}
                maxLength={1000}
                defaultValue={settings.site_bio || ''}
                className="field"
                placeholder="A short description shown at the top of the store…"
              />
              <p className="text-xs muted mt-1">Shown on the homepage hero. Leave empty to use the default text.</p>
            </div>
            <div>
              <label className="block mb-2 text-sm font-medium">Profile Picture</label>
              <div className="flex items-start gap-3">
                <img
                  src={avatarPending ? avatarPending.url : (settings.avatar_url ? `${settings.avatar_url}?v=${avatarVersion}` : '')}
                  alt="Profile picture"
                  className="h-20 w-20 object-cover rounded-xl border border-[var(--border)] bg-black/40"
                  style={{ display: avatarPending || settings.avatar_url ? '' : 'none' }}
                />
                <div className="space-y-2 flex-1">
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp"
                    className="text-xs muted"
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      if (!f) { setAvatarPending(null); return }
                      if (f.size > 5 * 1024 * 1024) { setMsg('Image too large — maximum 5 MB'); return }
                      const reader = new FileReader()
                      reader.onload = () => setAvatarPending({ name: f.name, url: String(reader.result), dataUrl: String(reader.result) })
                      reader.readAsDataURL(f)
                    }}
                  />
                  {avatarPending && (
                    <p className="text-xs muted">Selected: {avatarPending.name} — click Upload to apply.</p>
                  )}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="btn btn-outline py-1.5 px-3 text-xs"
                      disabled={avatarUploading || (!avatarPending && !settings.avatar_url)}
                      onClick={async () => {
                        setAvatarUploading(true)
                        try {
                          await adminUploadAvatar(avatarPending ? avatarPending.dataUrl : null)
                          setAvatarPending(null)
                          setAvatarVersion((v) => v + 1)
                          setSettingsState({ ...settings, avatar_url: avatarPending ? '/api/avatar' : '' })
                          setMsg('Profile picture updated!')
                        } catch (e: any) { setMsg('Picture upload failed: ' + e.message) }
                        finally { setAvatarUploading(false) }
                      }}
                    >
                      {avatarUploading ? 'Uploading…' : avatarPending ? 'Upload Picture' : 'Remove Picture'}
                    </button>
                    {avatarPending && (
                      <button type="button" className="btn btn-outline py-1.5 px-3 text-xs" onClick={() => setAvatarPending(null)}>Cancel</button>
                    )}
                  </div>
                </div>
              </div>
              <p className="text-xs muted mt-1">PNG, JPEG, GIF or WebP — max 5 MB. Shown on the homepage; goes live immediately after upload.</p>
            </div>

            <h3 className="text-lg font-bold pt-4 border-t border-[var(--border)]">Discord Link Preview</h3>
            <p className="muted text-xs">Controls the title, description, and banner shown when your store URL is shared on Discord, Twitter/X, and other platforms. Title &amp; description save with <b>Save Settings</b>; the banner uploads immediately.</p>
            <div className="grid md:grid-cols-2 gap-4">
              <div>
                <label className="block mb-2 text-sm font-medium">Preview Title</label>
                <input name="og_title" className="field" maxLength={200} value={ogTitle} onChange={(e) => setOgTitle(e.target.value)} placeholder="SpoFex Store | Official Digital Store" />
                <p className="text-xs muted mt-1">{ogTitle.length}/200 — leave empty to use the default.</p>
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Preview Banner Image</label>
                <div className="flex items-start gap-3">
                  <img
                    src={ogPending ? ogPending.url : `${settings.og_image === '1' || settings.og_image === 'true' ? '/api/og-image' : '/og-banner.png'}?v=${ogImgVersion}`}
                    alt="Link preview banner"
                    className="h-20 w-36 object-cover rounded-lg border border-[var(--border)] bg-black/40"
                  />
                  <div className="space-y-2 flex-1">
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/gif,image/webp"
                      className="text-xs muted"
                      onChange={(e) => {
                        const f = e.target.files?.[0]
                        if (!f) { setOgPending(null); return }
                        if (f.size > 5 * 1024 * 1024) { setMsg('Image too large — maximum 5 MB'); return }
                        const reader = new FileReader()
                        reader.onload = () => setOgPending({ name: f.name, url: String(reader.result), dataUrl: String(reader.result) })
                        reader.readAsDataURL(f)
                      }}
                    />
                    {ogPending && (
                      <p className="text-xs muted">Selected: {ogPending.name} — click Upload to apply.</p>
                    )}
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className="btn btn-outline py-1.5 px-3 text-xs"
                        disabled={ogUploading || (!ogPending && settings.og_image !== '1' && settings.og_image !== 'true')}
                        onClick={async () => {
                          setOgUploading(true)
                          try {
                            await adminUploadOgImage(ogPending ? ogPending.dataUrl : null)
                            setOgPending(null)
                            setOgImgVersion((v) => v + 1)
                            setSettingsState({ ...settings, og_image: ogPending ? '1' : '0' })
                            setMsg('Preview banner updated!')
                          } catch (e: any) { setMsg('Banner upload failed: ' + e.message) }
                          finally { setOgUploading(false) }
                        }}
                      >
                        {ogUploading ? 'Uploading…' : ogPending ? 'Upload Banner' : 'Remove Custom Banner'}
                      </button>
                      {ogPending && (
                        <button type="button" className="btn btn-outline py-1.5 px-3 text-xs" onClick={() => setOgPending(null)}>Cancel</button>
                      )}
                    </div>
                  </div>
                </div>
                <p className="text-xs muted mt-1">PNG, JPEG, GIF or WebP — max 5 MB. Recommended 1200×630. Removing restores the default banner.</p>
              </div>
              <div className="md:col-span-2">
                <label className="block mb-2 text-sm font-medium">Preview Description / Bio</label>
                <textarea name="og_description" rows={4} maxLength={1000} value={ogDesc} onChange={(e) => setOgDesc(e.target.value)} className="field" placeholder="SpoFex Store — official digital store for gift cards, game credits, and redeem codes." />
                <p className="text-xs muted mt-1">{ogDesc.length}/1000 — Discord shows roughly the first ~200 characters. Leave empty to use the default.</p>
              </div>
            </div>

            {/* Live Discord-style preview */}
            <div className="panel p-4 max-w-xl">
              <p className="text-xs muted mb-2 font-semibold uppercase tracking-wide">Live Preview — how the link looks on Discord</p>
              <div className="rounded-lg border border-[#1e1f22] bg-[#313338] p-3">
                <div className="flex gap-3">
                  <img
                    src={ogPending ? ogPending.url : `${settings.og_image === '1' || settings.og_image === 'true' ? '/api/og-image' : '/og-banner.png'}?v=${ogImgVersion}`}
                    alt=""
                    className="h-[68px] w-[120px] rounded object-cover bg-black/40 shrink-0"
                  />
                  <div className="min-w-0">
                    <p className="text-white font-semibold text-[15px] leading-tight truncate">
                      {(ogTitle.trim() || settings.og_title || 'SpoFex Store | Official Digital Store')}
                    </p>
                    <p className="text-[#b5bac1] text-[13px] leading-snug line-clamp-2 mt-0.5">
                      {(ogDesc.trim() || settings.og_description || 'SpoFex Store — official digital store for gift cards, game credits, and redeem codes.')}
                    </p>
                    <p className="text-[#949ba4] text-[11px] mt-1">spofex.shop</p>
                  </div>
                </div>
              </div>
              <p className="text-xs muted mt-2">
                Note: Discord caches link previews per URL. After saving, verify by pasting <code>https://spofex.shop/?v=2</code> into a Discord message box (the <code>?v=</code> param forces a fresh scrape). Bump the number each time you re-check.
              </p>
            </div>

            <button className="btn py-3 font-semibold">Save Settings</button>
          </form>
        )}
        
        {tab === 'orders' && (
          <div className="space-y-4">
            <div className="flex justify-between items-center">
              <div>
                <h2 className="text-xl font-bold">Orders ({getFilteredOrders().length})</h2>
                <p className="text-lg font-bold text-gradient mt-1">Total: ${getTotalRevenue().toFixed(2)}</p>
              </div>
              <div className="flex gap-2">
                <button className={`btn py-2 px-3 text-sm ${orderFilter === 'all' ? '' : 'btn-outline'}`} onClick={() => setOrderFilter('all')}>All Time</button>
                <button className={`btn py-2 px-3 text-sm ${orderFilter === 'week' ? '' : 'btn-outline'}`} onClick={() => setOrderFilter('week')}>This Week</button>
                <button className={`btn py-2 px-3 text-sm ${orderFilter === 'today' ? '' : 'btn-outline'}`} onClick={() => setOrderFilter('today')}>Today</button>
              </div>
            </div>
            {getFilteredOrders().length === 0 ? <p className="muted">No orders for this period</p> : (
              <div className="space-y-3">
                {getFilteredOrders().map((order: any, idx: number) => (
                  <div key={idx} className="panel p-4">
                    <div className="grid md:grid-cols-4 gap-4 text-sm">
                      <div>
                        <p className="muted text-xs mb-1">Product{(order.items || 1) > 1 ? 's' : ''}</p>
                        <p className="font-semibold">{order.product}{(order.items || 1) > 1 ? ` +${order.items - 1} more` : ''}</p>
                      </div>
                      <div>
                        <p className="muted text-xs mb-1">Plan</p>
                        <p className="font-semibold">{order.plan}</p>
                      </div>
                      <div>
                        <p className="muted text-xs mb-1">Price</p>
                        <p className="font-semibold">${order.price}</p>
                      </div>
                      <div>
                        <p className="muted text-xs mb-1">Date</p>
                        <p className="font-semibold">{order.date ? new Date(order.date).toLocaleString() : 'N/A'}</p>
                      </div>
                    </div>
                    <div className="grid md:grid-cols-4 gap-4 text-sm mt-3 pt-3 border-t border-[var(--border)]">
                      <div>
                        <p className="muted text-xs mb-1">Order</p>
                        <p className="font-semibold font-mono text-sm">#{order.short_id || order.id}</p>
                      </div>
                      <div>
                        <p className="muted text-xs mb-1">Discord</p>
                        <p className="font-semibold">{order.discord}</p>
                      </div>
                      <div>
                        <p className="muted text-xs mb-1">Method</p>
                        <p className="font-semibold">{order.method}</p>
                      </div>
                      <div>
                        <p className="muted text-xs mb-1">TXID</p>
                        <p className="font-semibold break-all">{order.txid || 'N/A'}</p>
                      </div>
                      <div>
                        <p className="muted text-xs mb-1">Receipt</p>
                        {order.proof ? (
                          <a href={order.proof} target="_blank" rel="noopener noreferrer">
                            <img src={order.proof} alt="Receipt" className="h-16 rounded-lg border border-[var(--border)] object-cover" />
                          </a>
                        ) : (
                          <p className="font-semibold">N/A</p>
                        )}
                      </div>
                      <div>
                        <p className="muted text-xs mb-1">Status</p>
                        <p className="font-semibold">{order.status}{order.license_status && order.license_status !== 'none' ? ` · license: ${order.license_status}` : ''}</p>
                        {order.status === 'cancelled' && order.revoke_status && order.revoke_status !== 'none' && (
                          <p className={`text-xs ${order.revoke_status === 'succeeded' ? 'text-green-400' : 'text-amber-400'}`}>
                            revoke: {order.revoke_status}{order.revoke_error ? ` — ${order.revoke_error}` : ''}
                          </p>
                        )}
                        {order.discord_verified && <p className="muted text-xs">✓ Discord verified</p>}
                        {order.verified_by && <p className="muted text-xs">✓ by {order.verified_by}</p>}
                        {order.cancelled_by && <p className="muted text-xs">✗ by {order.cancelled_by}</p>}
                        <div className="flex gap-2 mt-1 flex-wrap">
                          <button className="text-xs text-blue-400 hover:underline" onClick={() => openTicket(order.id)}>Open ticket</button>
                          {order.status === 'pending' && (
                            <>
                              <button className="text-xs text-green-400 hover:underline" onClick={() => setOrderStatus(order.id, 'paid')}>Mark paid</button>
                              <button className="text-xs text-red-400 hover:underline" onClick={() => setOrderStatus(order.id, 'cancelled')}>Cancel</button>
                            </>
                          )}
                          {order.status === 'paid' && order.license_status !== 'fulfilled' && (
                            <button className="text-xs text-purple-400 hover:underline" onClick={() => fulfillLicense(order.id)}>Confirm license</button>
                          )}
                          {order.status === 'paid' && (order.license_status === 'fulfilled' || order.license_status === 'partial') && (
                            <button className="text-xs text-cyan-400 hover:underline" onClick={() => resendDM(order.id)}>Resend DM</button>
                          )}
                          {(order.status === 'cancelled' || order.status === 'refunded') && ['failed', 'pending', 'manual_review'].includes(order.revoke_status) && (
                            <button className="text-xs text-amber-400 hover:underline" onClick={() => retryRevoke(order.id)}>Retry revoke</button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'grants' && (() => {
          const grantStatus = (g: any) => (g.active ? 'active' : g.disabled ? 'inactive' : g.revoked ? 'revoked' : 'ended')
          const visibleGrants = grants.filter((g: any) => grantFilter === 'all' || grantStatus(g) === grantFilter)
          return (
          <div className="space-y-4">
            <div className="flex justify-between items-center flex-wrap gap-3">
              <h2 className="text-xl font-bold">Access Grants ({grants.filter(g => g.active).length} active)</h2>
              <div className="flex gap-2">
                {(['all', 'active', 'inactive', 'revoked', 'ended'] as const).map((f) => (
                  <button key={f} className={`btn py-2 px-3 text-sm ${grantFilter === f ? '' : 'btn-outline'}`} onClick={() => setGrantFilter(f)}>
                    {f[0].toUpperCase() + f.slice(1)}
                  </button>
                ))}
              </div>
            </div>
            {visibleGrants.length === 0 ? <p className="muted">{grants.length === 0 ? 'No grants yet' : 'No grants match this filter'}</p> : (
              <div className="space-y-3">
                {visibleGrants.map((g: any) => (
                  <div key={g.id} className={`panel p-4 ${g.active ? '' : 'opacity-50'}`}>
                    <div className="grid md:grid-cols-5 gap-4 text-sm items-center">
                      <div>
                        <p className="muted text-xs mb-1">Member</p>
                        <p className="font-semibold">{g.discord_user || g.member_id}</p>
                      </div>
                      <div>
                        <p className="muted text-xs mb-1">Product</p>
                        <p className="font-semibold">{g.product || 'N/A'}</p>
                      </div>
                      <div>
                        <p className="muted text-xs mb-1">Plan</p>
                        <p className="font-semibold">{g.plan || 'N/A'}</p>
                      </div>
                      <div>
                        <p className="muted text-xs mb-1">Expires</p>
                        <p className="font-semibold">{g.expires_at >= 4102444800 ? 'Never' : g.expires_at ? new Date(g.expires_at * 1000).toLocaleString() : 'N/A'}</p>
                        {g.added_by && <p className="muted text-xs">added by {g.added_by}</p>}
                        {g.removed_by && <p className="muted text-xs">removed by {g.removed_by}</p>}
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`text-xs font-semibold px-2 py-1 rounded ${
                            g.active ? 'bg-green-500/20 text-green-400'
                            : g.disabled ? 'bg-yellow-500/20 text-yellow-400'
                            : 'bg-red-500/20 text-red-400'
                          }`}
                        >
                          {g.active ? 'Active' : g.disabled ? 'Inactive' : g.revoked ? 'Revoked' : 'Ended'}
                        </span>
                        {g.active && (
                          <button className="text-xs text-yellow-400 hover:underline" onClick={() => toggleGrant(g)}>Remove activation</button>
                        )}
                        {g.disabled && !g.revoked && (
                          <button className="text-xs text-green-400 hover:underline" onClick={() => toggleGrant(g)}>Activate</button>
                        )}
                        {g.active && (
                          <button className="text-xs text-red-400 hover:underline" onClick={() => revokeGrant(g.id)}>Revoke</button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          )
        })()}

        {tab === 'coupons' && (
          <div className="space-y-6">
            <form onSubmit={handleAddCoupon} className="panel p-6 space-y-4">
              <h2 className="text-xl font-bold">Add New Coupon</h2>
              <div className="grid md:grid-cols-2 gap-4">
                <input 
                  type="text" 
                  className="field" 
                  placeholder="Coupon code (e.g., SAVE20)" 
                  value={newCouponCode}
                  onChange={(e) => setNewCouponCode(e.target.value)}
                  required 
                />
                <input 
                  type="number" 
                  className="field" 
                  placeholder="Discount % (e.g., 20)" 
                  value={newCouponDiscount}
                  onChange={(e) => setNewCouponDiscount(e.target.value)}
                  min="1"
                  max="100"
                  required 
                />
              </div>
              <button className="btn py-3 font-semibold">Add Coupon</button>
            </form>
            
            <div className="space-y-4">
              <h2 className="text-xl font-bold">Coupons ({coupons.length})</h2>
              {coupons.length === 0 ? (
                <p className="muted">No coupons yet</p>
              ) : (
                <div className="space-y-3">
                  {coupons.map((coupon: any) => (
                    <div key={coupon.id} className="panel p-4 flex justify-between items-center">
                      <div>
                        <p className="font-bold text-lg">{coupon.code}</p>
                        <p className="muted text-sm">{coupon.discount_percent}% discount</p>
                        <p className={`text-sm ${coupon.active ? 'text-green-400' : 'text-red-400'}`}>
                          {coupon.active ? 'Active' : 'Inactive'}
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <button 
                          className="btn btn-outline py-2 px-3 text-sm"
                          onClick={() => couponAction('toggle', coupon.code)}
                        >
                          {coupon.active ? 'Disable' : 'Enable'}
                        </button>
                        <button 
                          className="btn py-2 px-3 text-sm bg-red-500/20 hover:bg-red-500/30"
                          onClick={() => couponAction('delete', coupon.code)}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </main>
      <footer className="border-t border-[var(--border)] mt-20 py-6 text-center">
        <p className="muted text-sm">RobRun Admin Panel</p>
      </footer>
    </div>
  )
}
