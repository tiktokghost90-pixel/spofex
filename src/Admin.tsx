import { useState, type FormEvent } from 'react'
import { getProducts, setProducts, getSettings, setSettings, addCoupon, toggleCoupon, deleteCoupon, type Product } from './data/store'

export function Admin({ onProductsChange, onSettingsChange }: { onProductsChange: () => void; onSettingsChange: () => void }) {
  const [password, setPassword] = useState('')
  const [loggedIn, setLoggedIn] = useState(false)
  const [msg, setMsg] = useState('')
  const [tab, setTab] = useState<'products' | 'settings' | 'orders' | 'coupons'>('products')
  const [products, setProductsState] = useState<Product[]>(getProducts())
  const [settings, setSettingsState] = useState(getSettings())
  const [orders] = useState<any[]>(JSON.parse(localStorage.getItem('spofex_orders') || '[]'))
  const [orderFilter, setOrderFilter] = useState<'all' | 'today' | 'week'>('all')
  const [newCouponCode, setNewCouponCode] = useState('')
  const [newCouponDiscount, setNewCouponDiscount] = useState('')

  const login = () => {
    if (password === 'skodler') {
      setLoggedIn(true)
      setMsg('Welcome back!')
    } else {
      setMsg('Invalid password')
    }
  }

  const saveSettings = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const formData = new FormData(e.currentTarget)
    const newSettings = {
      ...settings, // Preserve existing settings including coupons
      discord_invite: formData.get('discord_invite') as string,
      discord_webhook: formData.get('discord_webhook') as string,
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
    }
    setSettings(newSettings)
    setSettingsState(newSettings)
    setMsg('Settings saved successfully!')
    onSettingsChange()
  }

  const addProduct = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const formData = new FormData(e.currentTarget)
    const newProduct: Product = {
      id: formData.get('product_id') as string,
      name: formData.get('product_name') as string,
      about: formData.get('product_about') as string,
      image: formData.get('product_image') as string,
      plans: [
        { label: '1 Week', value: 1, price: 0, stock: 0 },
        { label: '2 Weeks', value: 2, price: 0, stock: 0 },
        { label: '1 Month', value: 4, price: 0, stock: 0 },
        { label: 'Lifetime', value: 999, price: 0, stock: 0 },
      ]
    }
    setProducts([...products, newProduct])
    setProductsState([...products, newProduct])
    setMsg('Product added successfully!')
    onProductsChange()
    e.currentTarget.reset()
  }

  const editProduct = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const formData = new FormData(e.currentTarget)
    const id = formData.get('product_id') as string
    const updated = products.map(p =>
      p.id === id
        ? {
            ...p,
            name: formData.get('product_name') as string,
            about: formData.get('product_about') as string,
            image: formData.get('product_image') as string,
          }
        : p
    )
    setProducts(updated)
    setProductsState(updated)
    setMsg('Product updated successfully!')
    onProductsChange()
  }

  const updatePlan = (productId: string, planIndex: number, field: 'price' | 'stock', value: number) => {
    const updated = products.map(p => {
      if (p.id === productId) {
        const newPlans = [...p.plans]
        newPlans[planIndex] = { ...newPlans[planIndex], [field]: value }
        return { ...p, plans: newPlans }
      }
      return p
    })
    setProducts(updated)
    setProductsState(updated)
    setMsg('Plan updated successfully!')
    onProductsChange()
  }

  const deleteProduct = (id: string) => {
    const updated = products.filter(p => p.id !== id)
    setProducts(updated)
    setProductsState(updated)
    setMsg('Product deleted successfully!')
    onProductsChange()
  }

  const handleAddCoupon = (e: FormEvent) => {
    e.preventDefault()
    if (!newCouponCode || !newCouponDiscount) {
      setMsg('Please fill in all fields')
      return
    }
    const success = addCoupon(newCouponCode, parseFloat(newCouponDiscount))
    if (success) {
      setMsg('Coupon added successfully!')
      setNewCouponCode('')
      setNewCouponDiscount('')
      setSettingsState(getSettings())
    } else {
      setMsg('Coupon code already exists')
    }
  }

  const getFilteredOrders = () => {
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)

    return orders.filter(order => {
      const orderDate = new Date(order.date)
      if (orderFilter === 'today') {
        return orderDate >= today
      } else if (orderFilter === 'week') {
        return orderDate >= weekAgo
      }
      return true
    })
  }

  const getTotalRevenue = () => {
    const filtered = getFilteredOrders()
    return filtered.reduce((sum: number, order: any) => sum + (order.price || 0), 0)
  }

  if (!loggedIn) {
    return (
      <div className="min-h-svh flex items-center justify-center p-4" style={{ background: 'linear-gradient(135deg, var(--bg-dark) 0%, var(--bg-navy) 100%)' }}>
        <div className="panel p-8 w-full max-w-md pulse-glow">
          <h1 className="text-2xl font-bold mb-6 text-center text-gradient">SPOFEX Admin Login</h1>
          <div className="space-y-4">
            <input type="password" className="field" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && login()} />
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
            S
          </div>
          <span className="text-xl font-bold text-gradient tracking-wider">SPOFEX Admin</span>
        </a>
        <button className="muted hover:text-white text-sm" onClick={() => setLoggedIn(false)}>Logout</button>
      </header>
      <main className="wrap py-8">
        <div className="flex gap-2 mb-6 flex-wrap">
          <button className={`btn py-2 px-4 text-sm ${tab === 'products' ? '' : 'btn-outline'}`} onClick={() => setTab('products')}>Products</button>
          <button className={`btn py-2 px-4 text-sm ${tab === 'settings' ? '' : 'btn-outline'}`} onClick={() => setTab('settings')}>Settings</button>
          <button className={`btn py-2 px-4 text-sm ${tab === 'coupons' ? '' : 'btn-outline'}`} onClick={() => setTab('coupons')}>Coupons</button>
          <button className={`btn py-2 px-4 text-sm ${tab === 'orders' ? '' : 'btn-outline'}`} onClick={() => setTab('orders')}>Orders</button>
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
              </div>
              <button className="btn py-3 font-semibold">Add Product</button>
            </form>
            
            <div className="space-y-4">
              <h2 className="text-xl font-bold">Products ({products.length})</h2>
              {products.map((p) => (
                <form key={p.id} onSubmit={editProduct} className="panel p-5 space-y-4">
                  <div className="flex justify-between items-start">
                    <h3 className="text-lg font-bold">{p.name}</h3>
                    <button type="button" className="muted hover:text-red-400 text-sm px-3 py-1 border border-[var(--border)] rounded-lg" onClick={() => deleteProduct(p.id)}>Delete</button>
                  </div>
                  <input name="product_id" className="field" defaultValue={p.id} readOnly />
                  <input name="product_name" className="field" placeholder="Product name" defaultValue={p.name} />
                  <input name="product_about" className="field" placeholder="Description" defaultValue={p.about} />
                  <input name="product_image" className="field" placeholder="Image URL" defaultValue={p.image} />
                  {p.image && (
                    <div className="mt-2">
                      <p className="muted text-xs mb-2">Preview:</p>
                      <img src={p.image} alt={p.name} className="w-20 h-14 object-cover rounded-lg" />
                    </div>
                  )}
                  <div className="space-y-2 pt-4 border-t border-[var(--border)]">
                    <h4 className="font-semibold text-sm mb-3">Plans & Stock</h4>
                    {p.plans.map((plan, idx) => (
                      <div key={idx} className="grid grid-cols-3 gap-2">
                        <div className="p-2 bg-[var(--bg-dark)] rounded-lg border border-[var(--border)]">
                          <p className="muted text-xs mb-1">Plan</p>
                          <p className="font-medium text-sm">{plan.label}</p>
                        </div>
                        <div>
                          <label className="block text-xs muted mb-1">Price ($)</label>
                          <input type="number" step="0.01" className="field text-sm py-2" value={plan.price || 0} onChange={(e) => updatePlan(p.id, idx, 'price', parseFloat(e.target.value) || 0)} />
                        </div>
                        <div>
                          <label className="block text-xs muted mb-1">Stock</label>
                          <input type="number" className="field text-sm py-2" value={plan.stock} onChange={(e) => updatePlan(p.id, idx, 'stock', parseInt(e.target.value) || 0)} />
                        </div>
                      </div>
                    ))}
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
                <label className="block mb-2 text-sm font-medium">Discord Invite URL</label>
                <input name="discord_invite" className="field" placeholder="https://discord.gg/..." defaultValue={settings.discord_invite || ''} />
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Discord Username</label>
                <input name="discord_username" className="field" placeholder="Your Discord username" defaultValue={settings.discord_username || ''} />
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Admin Discord Tag (for webhook mentions)</label>
                <input name="admin_tag_name" className="field" placeholder="e.g., frank.klop" defaultValue={settings.admin_tag_name || 'frank.klop'} />
              </div>
              <div>
                <label className="block mb-2 text-sm font-medium">Discord Webhook URL</label>
                <input name="discord_webhook" className="field" placeholder="https://discord.com/api/webhooks/..." defaultValue={settings.discord_webhook || ''} />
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
                {getFilteredOrders().map((order, idx) => (
                  <div key={idx} className="panel p-4">
                    <div className="grid md:grid-cols-4 gap-4 text-sm">
                      <div>
                        <p className="muted text-xs mb-1">Product</p>
                        <p className="font-semibold">{order.product}</p>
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
                        <p className="font-semibold">{new Date(order.date).toLocaleString()}</p>
                      </div>
                    </div>
                    <div className="grid md:grid-cols-3 gap-4 text-sm mt-3 pt-3 border-t border-[var(--border)]">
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
                        <p className="font-semibold">{order.txid || 'N/A'}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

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
              <h2 className="text-xl font-bold">Coupons ({settings.coupons?.length || 0})</h2>
              {(!settings.coupons || settings.coupons.length === 0) ? (
                <p className="muted">No coupons yet</p>
              ) : (
                <div className="space-y-3">
                  {settings.coupons.map((coupon: any, idx: number) => (
                    <div key={idx} className="panel p-4 flex justify-between items-center">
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
                          onClick={() => {
                            toggleCoupon(coupon.code)
                            setSettingsState(getSettings())
                          }}
                        >
                          {coupon.active ? 'Disable' : 'Enable'}
                        </button>
                        <button 
                          className="btn py-2 px-3 text-sm bg-red-500/20 hover:bg-red-500/30"
                          onClick={() => {
                            deleteCoupon(coupon.code)
                            setSettingsState(getSettings())
                          }}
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
        <p className="muted text-sm">SPOFEX Admin Panel</p>
      </footer>
    </div>
  )
}
