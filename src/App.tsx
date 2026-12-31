import { useEffect, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { OrderStatus } from './Checkout'
import { Admin } from './Admin'
import { fetchProducts, fetchSettings, validateCoupon, createOrder, uploadProof, checkMember, DEFAULT_SETTINGS, type Product } from './data/store'

const idFromHash = () => {
  const raw = window.location.hash.slice(1)
  try { return decodeURIComponent(raw) } catch { return raw }
}

type CartItem = { product: string; productId: string; planId?: number; name: string; duration: string; durationValue: number; price: number; quantity: number }

export default function App() {
  const [id, setId] = useState(idFromHash)
  const [products, setProducts] = useState<Product[]>([])
  const [settings, setSettingsState] = useState<any>(DEFAULT_SETTINGS)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [cart, setCart] = useState<CartItem[]>([])
  const [cartOpen, setCartOpen] = useState(false)
  const [mobileMenu, setMobileMenu] = useState(false)
  const [checkoutSource, setCheckoutSource] = useState('')

  useEffect(() => {
    const onHash = () => {
      setId(idFromHash())
      // Get checkout source when navigating to checkout
      if (window.location.hash === '#checkout') {
        setCheckoutSource(sessionStorage.getItem('checkout_source') || 'product')
      }
      // Clear buy_now_item when leaving checkout
      if (window.location.hash !== '#checkout') {
        sessionStorage.removeItem('buy_now_item')
      }
    }
    window.addEventListener('hashchange', onHash)
    // Check initial hash
    if (window.location.hash === '#checkout') {
      setCheckoutSource(sessionStorage.getItem('checkout_source') || 'product')
    }
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const refreshData = async () => {
    try {
      const [p, s] = await Promise.all([fetchProducts(), fetchSettings()])
      setProducts(p)
      setSettingsState(s)
    } catch (e) {
      console.error('Failed to load store data', e)
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    refreshData()
  }, [])

  useEffect(() => {
    if (settings.accent_color) {
      document.documentElement.style.setProperty('--primary', settings.accent_color)
    }
  }, [settings])

  const addToCart = (item: CartItem) => {
    setCart(prev => {
      const existing = prev.find(i => i.product === item.product && i.duration === item.duration)
      if (existing) {
        return prev.map(i => 
          i.product === item.product && i.duration === item.duration 
            ? { ...i, quantity: Math.min(i.quantity + 1, 10) }
            : i
        )
      }
      return [...prev, { ...item, quantity: 1 }]
    })
    
    // Show notification
    const notification = document.createElement('div')
    notification.className = 'fixed bottom-4 right-4 bg-gradient-to-r from-[var(--primary)] to-[var(--secondary)] text-white px-6 py-3 rounded-xl shadow-lg z-50 font-semibold'
    notification.textContent = 'Added to cart!'
    document.body.appendChild(notification)
    setTimeout(() => notification.remove(), 2000)
  }

  const updateQuantity = (index: number, delta: number) => {
    setCart(prev => prev.map((item, i) => {
      if (i === index) {
        const newQty = Math.max(1, Math.min(10, item.quantity + delta))
        return { ...item, quantity: newQty }
      }
      return item
    }))
  }

  const removeFromCart = (index: number) => {
    setCart(prev => prev.filter((_, i) => i !== index))
  }

  const clearCart = () => {
    setCart([])
  }

  const handleBuyNow = (product: Product, planIndex: number) => {
    const plan = product.plans[planIndex]
    const item = {
      product: product.id,
      productId: product.id,
      planId: plan.id,
      name: product.name,
      duration: plan.label,
      durationValue: plan.value,
      price: plan.price || 0,
      quantity: 1
    }
    setCart([item])
    // Store source and item in sessionStorage
    sessionStorage.setItem('checkout_source', 'product')
    sessionStorage.setItem('buy_now_item', JSON.stringify(item))
    setCheckoutSource('product')
    window.location.hash = '#checkout'
  }

  const handleOtherPayment = () => {
    if (settings.discord_invite) {
      window.open(settings.discord_invite, '_blank')
    } else {
      alert('Please configure Discord invite URL in admin panel first!')
    }
  }

  const product = products.find((p) => `product/${p.id}` === id)
  const hash = window.location.hash

  if (hash === '#admin') return <Admin onChanged={refreshData} />
  if (hash === '#cart') return <CartDrawer cart={cart} updateQuantity={updateQuantity} removeFromCart={removeFromCart} clearCart={clearCart} isOpen={true} onClose={() => window.location.hash = '#'} setCheckoutSource={setCheckoutSource} />
  if (hash === '#checkout') return <CheckoutPage items={cart} clearCart={clearCart} source={checkoutSource} settings={settings} />
  if (id.startsWith('order/')) return <OrderStatus token={id.slice(6)} />

  if (loading) {
    return (
      <div className="min-h-svh flex items-center justify-center">
        <div className="text-center space-y-4">
          <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-[var(--primary)] to-[var(--secondary)] animate-pulse mx-auto"></div>
          <p className="muted">Loading store…</p>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-svh">
      <Navbar 
        cartCount={cart.reduce((sum, item) => sum + item.quantity, 0)} 
        onCartClick={() => setCartOpen(true)}
        settings={settings}
        mobileMenu={mobileMenu}
        setMobileMenu={setMobileMenu}
      />
      
      <CartDrawer 
        cart={cart} 
        updateQuantity={updateQuantity} 
        removeFromCart={removeFromCart} 
        clearCart={clearCart} 
        isOpen={cartOpen} 
        onClose={() => setCartOpen(false)}
        setCheckoutSource={setCheckoutSource}
      />

      <main>
        {product ? (
          <ProductPage 
            product={product} 
            addToCart={addToCart}
            onBuyNow={handleBuyNow}
            onOtherPayment={handleOtherPayment}
          />
        ) : (
          <HomePage 
            products={products} 
            settings={settings}
            loadError={loadError}
          />
        )}
      </main>

      <Footer settings={settings} />
    </div>
  )
}

function Navbar({ cartCount, onCartClick, settings, mobileMenu, setMobileMenu }: any) {
  return (
    <nav className="sticky top-0 z-50 glass">
      <div className="wrap flex items-center justify-between py-4">
        <div className="flex items-center gap-8">
          <a href="#" className="flex items-center gap-3">
            {settings.logo_url ? (
              <img src={settings.logo_url} alt="Logo" className="w-10 h-10 rounded-xl object-contain" />
            ) : (
              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[var(--primary)] to-[var(--secondary)] flex items-center justify-center font-bold text-lg text-white">
                {(settings.site_name || 'SpoFex').charAt(0)}
              </div>
            )}
            <span className="text-xl font-bold tracking-tight">{settings.site_name || 'SpoFex'}</span>
          </a>
          
          <div className="hidden md:flex items-center gap-6">
            <a href="#" className="nav-link">Home</a>
            <a href="#products" className="nav-link">Products</a>
          </div>
        </div>

        <div className="flex items-center gap-4">
          {settings.discord_invite && (
            <a 
              href={settings.discord_invite} 
              target="_blank" 
              rel="noopener noreferrer" 
              className="hidden md:flex items-center justify-center px-4 py-2 rounded-lg text-sm font-semibold text-white transition-colors"
              style={{ backgroundColor: '#5865F2' }}
              onMouseEnter={(e) => e.currentTarget.style.backgroundColor = '#4752C4'}
              onMouseLeave={(e) => e.currentTarget.style.backgroundColor = '#5865F2'}
            >
              Discord
            </a>
          )}
          <button 
            className="relative p-2 rounded-lg hover:bg-white/5 transition-colors"
            onClick={onCartClick}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M7 18c-1.1 0-1.99.9-1.99 2S5.9 22 7 22s2-.9 2-2-.9-2-2-2zM1 2v2h2l3.6 7.59-1.35 2.45c-.16.28-.25.61-.25.96 0 1.1.9 2 2 2h12v-2H7.42c-.14 0-.25-.11-.25-.25l.03-.12.9-1.63h7.45c.75 0 1.41-.41 1.75-1.03l3.58-6.49c.08-.14.12-.31.12-.48 0-.55-.45-1-1-1H5.21l-.94-2H1zm16 16c-1.1 0-1.99.9-1.99 2s.89 2 1.99 2 2-.9 2-2-.9-2-2-2z"/></svg>
            {cartCount > 0 && (
              <motion.span 
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                className="absolute -top-1 -right-1 bg-gradient-to-r from-[var(--primary)] to-[var(--secondary)] text-white text-xs font-bold rounded-full w-5 h-5 flex items-center justify-center"
              >
                {cartCount}
              </motion.span>
            )}
          </button>
          
          <button 
            className="md:hidden p-2 rounded-lg hover:bg-white/5 transition-colors"
            onClick={() => setMobileMenu(!mobileMenu)}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z"/></svg>
          </button>
        </div>
      </div>

      <AnimatePresence>
        {mobileMenu && (
          <motion.div 
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="md:hidden border-t border-[var(--border)] py-4 px-4 space-y-4 bg-[var(--bg-dark)]"
          >
            <a href="#" className="nav-link block" onClick={() => setMobileMenu(false)}>Home</a>
            <a href="#products" className="nav-link block" onClick={() => setMobileMenu(false)}>Products</a>
            {settings.discord_invite && (
              <a 
                href={settings.discord_invite} 
                target="_blank" 
                rel="noopener noreferrer" 
                className="btn py-2 px-4 text-sm w-full"
                style={{ backgroundColor: '#5865F2' }}
                onMouseEnter={(e) => e.currentTarget.style.backgroundColor = '#4752C4'}
                onMouseLeave={(e) => e.currentTarget.style.backgroundColor = '#5865F2'}
              >
                Discord
              </a>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </nav>
  )
}

function CartDrawer({ cart, updateQuantity, removeFromCart, clearCart, isOpen, onClose, setCheckoutSource }: { 
  cart: CartItem[]; 
  updateQuantity: (index: number, delta: number) => void; 
  removeFromCart: (index: number) => void; 
  clearCart: () => void;
  isOpen: boolean; 
  onClose: () => void;
  setCheckoutSource: (source: string) => void;
}) {
  const total = cart.reduce((sum: number, item: CartItem) => sum + (item.price * item.quantity), 0)

  // Clear buy_now_item when cart is opened
  useEffect(() => {
    if (isOpen) {
      sessionStorage.removeItem('buy_now_item')
    }
  }, [isOpen])

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50"
          />
          <motion.div 
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', damping: 25, stiffness: 200 }}
            className="fixed right-0 top-0 bottom-0 w-full max-w-md glass z-50 p-6 overflow-y-auto"
          >
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-xl font-bold">Cart ({cart.length})</h2>
              <button onClick={onClose} className="p-2 hover:bg-white/5 rounded-lg transition-colors">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 16 5 21.59 6.41 17.59 12 22.18 17.59 20.59 19 12 13.41z"/></svg>
              </button>
            </div>

            {cart.length === 0 ? (
              <div className="text-center py-12">
                <p className="muted">Your cart is empty</p>
              </div>
            ) : (
              <div className="space-y-4">
                {cart.map((item: CartItem, i: number) => (
                  <div key={i} className="panel p-4 flex gap-4">
                    <div className="flex-1">
                      <h3 className="font-semibold">{item.name}</h3>
                      <p className="muted text-sm">{item.duration}</p>
                      <p className="font-bold mt-1">${item.price}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button 
                        onClick={() => updateQuantity(i, -1)}
                        className="w-8 h-8 rounded-lg bg-white/5 hover:bg-white/10 flex items-center justify-center transition-colors"
                      >
                        -
                      </button>
                      <span className="w-8 text-center">{item.quantity}</span>
                      <button 
                        onClick={() => updateQuantity(i, 1)}
                        className="w-8 h-8 rounded-lg bg-white/5 hover:bg-white/10 flex items-center justify-center transition-colors"
                      >
                        +
                      </button>
                    </div>
                    <button 
                      onClick={() => removeFromCart(i)}
                      className="muted hover:text-red-400 transition-colors p-2"
                    >
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
                    </button>
                  </div>
                ))}
              </div>
            )}

            {cart.length > 0 && (
              <div className="mt-6 pt-6 border-t border-[var(--border)] space-y-4">
                <div className="flex justify-between items-center">
                  <span className="muted">Subtotal</span>
                  <span className="font-bold">${total.toFixed(2)}</span>
                </div>
                <button 
                  onClick={() => {
                    sessionStorage.setItem('checkout_source', 'cart')
                    setCheckoutSource('cart')
                    onClose()
                    window.location.hash = '#checkout'
                  }} 
                  className="btn w-full py-4"
                >
                  Checkout
                </button>
                <button onClick={clearCart} className="btn btn-outline w-full py-3">
                  Clear Cart
                </button>
              </div>
            )}
          </motion.div>
        </>
      )}
    </AnimatePresence>
  )
}

function HomePage({ products, settings, loadError }: { 
  products: Product[]; 
  settings: any;
  loadError?: boolean;
}) {
  return (
    <div className="wrap">
      {loadError && (
        <div className="panel p-4 mb-6 border-red-500/40 text-red-300 text-sm">
          Could not load products from the server. If you're running locally, use <code>npm run build && npx wrangler dev</code> instead of <code>npm run dev</code> — the API runs inside the Worker.
        </div>
      )}
      {/* Hero Section */}
      <motion.section 
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6 }}
        className="py-24 md:py-32"
      >
        <div className="grid md:grid-cols-2 gap-12 items-center">
          <div className="space-y-8">
            {settings.avatar_url && (
              <motion.img
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ delay: 0.15 }}
                src={settings.avatar_url}
                alt="Profile"
                className="h-20 w-20 rounded-2xl border border-[var(--border)] object-cover"
              />
            )}
            <motion.div 
              initial={{ opacity: 0, x: -20 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: 0.2 }}
            >
              <h1 className="text-5xl md:text-7xl font-bold leading-tight tracking-tight">
                {settings.site_name || 'SpoFex'}
                <br />
                <span className="text-gradient">For making online games easier</span>
              </h1>
            </motion.div>
            <motion.p 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 0.3 }}
              className="muted text-xl max-w-lg leading-relaxed"
            >
              {(settings.site_bio || '').trim() || 'Premium gaming cheats and spoofer software, delivered instantly with secure payments and 24/7 support.'}
            </motion.p>
            <motion.div 
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.4 }}
              className="flex gap-4"
            >
              <a href="#products" className="btn py-4 px-8 text-lg">
                Browse Products
              </a>
              {settings.discord_invite && (
                <a href={settings.discord_invite} target="_blank" rel="noopener noreferrer" className="btn btn-outline py-4 px-8 text-lg">
                  Join Discord
                </a>
              )}
            </motion.div>
          </div>
          
          <motion.div 
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: 0.5, type: 'spring' }}
            className="relative hidden md:block"
          >
            <div className="absolute inset-0 bg-gradient-to-br from-[var(--primary)] to-[var(--secondary)] rounded-3xl opacity-20 blur-3xl"></div>
            <div className="relative grid grid-cols-2 gap-4">
              {products.slice(0, 4).map((product, i) => (
                <motion.a
                  key={i}
                  href={`#product/${encodeURIComponent(product.id)}`}
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.6 + i * 0.1 }}
                  className="panel p-6 block hover:border-[var(--primary)] transition-all"
                >
                  {product.image ? (
                    <div className="w-full h-24 rounded-lg overflow-hidden mb-3">
                      <img src={product.image} alt={product.name} className="w-full h-full object-cover" />
                    </div>
                  ) : (
                    <div className="w-full h-24 rounded-lg bg-gradient-to-br from-[var(--primary)]/20 to-[var(--secondary)]/20 flex items-center justify-center mb-3">
                      <svg width="32" height="32" viewBox="0 0 24 24" fill="currentColor" className="text-[var(--primary)] opacity-50"><path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/></svg>
                    </div>
                  )}
                  <p className="muted text-sm mb-2">{product.name}</p>
                  <p className="text-2xl font-bold">{(() => { const fp = (product.plans || []).find(pl => pl.price != null && pl.price > 0); return fp ? `$${fp.price}` : 'Soon' })()}</p>
                </motion.a>
              ))}
            </div>
          </motion.div>
        </div>
      </motion.section>

      {/* Products Section */}
      <motion.section 
        initial={{ opacity: 0, y: 20 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true }}
        transition={{ duration: 0.6 }}
        className="py-20"
        id="products"
      >
        <h2 className="text-3xl font-bold mb-8">Featured Products</h2>
        {products.length === 0 && !loadError && (
          <p className="muted py-8 text-center">No products available right now.</p>
        )}
        <div className="grid md:grid-cols-3 gap-6">
          {products.map((product: Product, i: number) => (
            <motion.div
              key={product.id}
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ delay: i * 0.1 }}
            >
              <a href={`#product/${encodeURIComponent(product.id)}`} className="block">
                <div className="panel p-0 overflow-hidden hover:border-[var(--primary)] transition-all">
                  {product.image ? (
                    <div className="aspect-video overflow-hidden">
                      <img src={product.image} alt={product.name} className="w-full h-full object-cover" />
                    </div>
                  ) : (
                    <div className="aspect-video bg-gradient-to-br from-[var(--primary)]/20 to-[var(--secondary)]/20 flex items-center justify-center">
                      <svg width="48" height="48" viewBox="0 0 24 24" fill="currentColor" className="text-[var(--primary)] opacity-50"><path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/></svg>
                    </div>
                  )}
                  <div className="p-6">
                    <h3 className="text-xl font-bold mb-2">{product.name}</h3>
                    <p className="muted mb-4 line-clamp-2">{product.about}</p>
                    <div className="flex justify-between items-center">
                      <span className="text-2xl font-bold text-gradient">{(() => { const fp = (product.plans || []).find(pl => pl.price != null && pl.price > 0); return fp ? `$${fp.price}` : 'Soon' })()}</span>
                      <span className="badge badge-violet">Popular</span>
                    </div>
                  </div>
                </div>
              </a>
            </motion.div>
          ))}
        </div>
      </motion.section>

      {/* Trust Section */}
      <motion.section 
        initial={{ opacity: 0, y: 20 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true }}
        transition={{ duration: 0.6 }}
        className="py-20"
      >
        <div className="grid md:grid-cols-3 gap-6">
          {[
            { icon: '⚡', title: 'Instant Delivery', desc: 'Get your cheat instantly after payment' },
            { icon: '🔒', title: 'Secure Payment', desc: 'Encrypted transactions with Binance Pay and USDT' },
            { icon: '💬', title: '24/7 Support', desc: 'Our team is always ready to help you' }
          ].map((item, i) => (
            <motion.div
              key={i}
              initial={{ opacity: 0, scale: 0.9 }}
              whileInView={{ opacity: 1, scale: 1 }}
              viewport={{ once: true }}
              transition={{ delay: i * 0.1 }}
              className="panel p-8 text-center"
            >
              <div className="text-4xl mb-4">{item.icon}</div>
              <h3 className="text-xl font-bold mb-2">{item.title}</h3>
              <p className="muted">{item.desc}</p>
            </motion.div>
          ))}
        </div>
      </motion.section>

      {/* Support Section */}
      <motion.section 
        initial={{ opacity: 0, y: 20 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true }}
        transition={{ duration: 0.6 }}
        className="py-20"
      >
        <div className="panel p-8 text-center max-w-2xl mx-auto">
          <h2 className="text-3xl font-bold mb-4">Need Support?</h2>
          <p className="muted mb-6">Join our Discord server for instant support and updates.</p>
          {settings.discord_invite ? (
            <a href={settings.discord_invite} target="_blank" rel="noopener noreferrer" className="btn py-4 px-8 text-lg">
              Join Discord Server
            </a>
          ) : (
            <p className="muted">Discord link not configured. Contact admin to set it up.</p>
          )}
          {settings.discord_username && (
            <div className="mt-6 p-4 bg-[var(--bg-dark)] rounded-lg border border-[var(--border)]">
              <p className="muted text-sm mb-2">Contact Support:</p>
              <p className="font-mono text-lg">{settings.discord_username}</p>
            </div>
          )}
        </div>
      </motion.section>
    </div>
  )
}

function ProductPage({ product, addToCart, onBuyNow, onOtherPayment }: { 
  product: Product; 
  catalog?: any; 
  addToCart: (item: CartItem) => void; 
  onBuyNow: (product: Product, planIndex: number) => void;
  onOtherPayment: () => void;
}) {
  const [i, setI] = useState(0)
  const plans = product.plans || []
  const base = plans[i]
  const plan = base && { ...base, price: base.price }
  const price = plan?.price
  const canBuy = !!plan && price != null && price > 0

  return (
    <div className="wrap py-12">
      <a href="#" className="muted flex items-center gap-2 hover:text-white transition-colors text-sm mb-8 inline-block">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>
        Back to Products
      </a>
      
      <div className="grid gap-12 lg:grid-cols-2">
        <div className="space-y-6">
          <div className="aspect-video rounded-2xl overflow-hidden border border-[var(--border)] bg-[var(--bg-card)]">
            {product.image ? (
              <img src={product.image} alt={product.name} className="w-full h-full object-cover" onError={(e) => {
                (e.target as HTMLImageElement).style.display = 'none'
                const fallback = (e.target as HTMLImageElement).nextElementSibling as HTMLElement
                if (fallback) fallback.style.display = 'flex'
              }} />
            ) : null}
            <div className={`w-full h-full bg-gradient-to-br from-[var(--primary)] to-[var(--secondary)] flex items-center justify-center ${product.image ? 'hidden' : ''}`}>
              <svg width="80" height="80" viewBox="0 0 24 24" fill="white" className="opacity-30"><path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/></svg>
            </div>
          </div>
        </div>

        <div className="space-y-6">
          <div>
            <span className="badge badge-violet mb-3">Subscription</span>
            <h1 className="text-4xl md:text-5xl font-bold mb-4">{product.name}</h1>
            <p className="muted text-lg leading-relaxed">{product.about}</p>
          </div>

          <div className="panel p-6 space-y-6">
            <h2 className="text-xl font-bold">Select Plan</h2>
            <div className="space-y-3">
              {plans.length === 0 ? (
                <p className="muted text-center py-4">No plans available right now.</p>
              ) : plans.map((p, n) => (
                <button 
                  key={`${p.label}-${n}`} 
                  aria-pressed={n === i} 
                  onClick={() => setI(n)} 
                  className="choice w-full p-5 text-left"
                >
                  <div className="flex justify-between items-center">
                    <div>
                      <span className="font-semibold text-lg">{p.label}</span>
                    </div>
                    <div className="text-right">
                      <span className="text-2xl font-bold text-gradient">
                        {p.price !== null && p.price > 0 ? `$${p.price}` : 'Coming soon'}
                      </span>
                    </div>
                  </div>
                </button>
              ))}
            </div>

            <div className="pt-6 border-t border-[var(--border)] space-y-4">
              <div className="flex justify-between items-center">
                <div>
                  <p className="text-3xl font-bold text-gradient">
                    {price != null && price > 0 ? `$${price}` : 'Coming soon'}
                  </p>
                </div>
              </div>
              <div className="flex gap-3">
                <button 
                  className="btn flex-1 py-4 font-semibold text-lg" 
                  disabled={!canBuy} 
                  onClick={() => onBuyNow(product, i)}
                >
                  Buy Now
                </button>
                <button 
                  className="btn btn-secondary flex-1 py-4 font-semibold text-lg" 
                  disabled={!canBuy} 
                  onClick={() => addToCart({ 
                    product: product.id, 
                    productId: product.id,
                    planId: base.id,
                    name: product.name, 
                    duration: base.label, 
                    durationValue: base.value,
                    price: plan?.price || 0,
                    quantity: 1
                  })}
                >
                  Add to Cart
                </button>
              </div>
              <button 
                className="btn btn-outline w-full py-3 font-semibold" 
                onClick={onOtherPayment}
              >
                Get Support (Discord)
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function CheckoutPage({ items, clearCart, source = 'product', settings }: { 
  items: CartItem[]; 
  clearCart: () => void; 
  source?: string;
  settings: any;
}) {
  const [selectedMethod, setSelectedMethod] = useState('')
  const [discord, setDiscord] = useState('')
  const [txid, setTxid] = useState('')
  const [proofFile, setProofFile] = useState<File | null>(null)
  const [processing, setProcessing] = useState(false)
  const [success, setSuccess] = useState(false)
  const [orderToken, setOrderToken] = useState('')
  const [placedOrderId, setPlacedOrderId] = useState('')
  const [orderError, setOrderError] = useState('')
  const [needsJoin, setNeedsJoin] = useState(false)
  const [memberStatus, setMemberStatus] = useState<'idle' | 'checking' | 'verified' | 'not_found' | 'error'>('idle')
  const [memberError, setMemberError] = useState('')
  const [couponCode, setCouponCode] = useState('')
  const [discount, setDiscount] = useState(0)
  const [couponValid, setCouponValid] = useState<boolean | null>(null)
  const [buyNowItems, setBuyNowItems] = useState<CartItem[]>([])
  const [placedItems, setPlacedItems] = useState<CartItem[]>([])
  const [oauthUser, setOauthUser] = useState<{ id: string; username: string } | null>(null)

  // Check existing Discord OAuth session on mount
  useEffect(() => {
    fetch('/api/discord/whoami')
      .then(r => r.json() as Promise<{ verified?: boolean; id?: string; username?: string }>)
      .then(d => {
        if (d?.verified && d.id) {
          setOauthUser({ id: d.id, username: d.username || d.id })
          setDiscord(prev => prev || d.username || '')
        }
      })
      .catch(() => {})
  }, [])

  // Check for buy now item on mount
  useEffect(() => {
    const storedItem = sessionStorage.getItem('buy_now_item')
    if (storedItem) {
      try {
        const item = JSON.parse(storedItem)
        setBuyNowItems([item])
      } catch (e) {
        // Invalid data, ignore
      }
    }
  }, [])

  // Combine cart items with buy now item if cart is empty
  const checkoutItems = items.length > 0 ? items : buyNowItems

  // Order confirmed — show this BEFORE the empty-cart check, because the
  // cart is cleared on success and checkoutItems becomes empty.
  if (success) {
    return (
      <div className="wrap py-12">
        <div className="panel p-12 text-center max-w-lg mx-auto">
          <motion.div
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            className="w-20 h-20 rounded-full bg-green-500/20 flex items-center justify-center mx-auto mb-6"
          >
            <svg width="40" height="40" viewBox="0 0 24 24" fill="green" className="text-green-400"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>
          </motion.div>
          <h2 className="text-2xl font-bold mb-3">Order Confirmed!</h2>
          <p className="muted mb-6">Your order has been received. We'll process it and deliver your codes shortly.</p>
          {placedOrderId && (
            <p className="mb-4 text-sm">Order <span className="font-mono font-semibold">#{placedOrderId}</span></p>
          )}
          {placedItems.length > 0 && (
            <div className="text-left mb-6 space-y-2">
              {placedItems.map((item, i) => (
                <div key={i} className="flex justify-between text-sm border-b border-[var(--border)] pb-2 last:border-0">
                  <span>{item.name} — {item.duration} × {item.quantity}</span>
                  <span className="font-semibold">${(item.price * item.quantity).toFixed(2)}</span>
                </div>
              ))}
            </div>
          )}
          {orderToken && (
            <a href={`#order/${orderToken}`} className="btn inline-block mb-4">Track Your Order</a>
          )}
          {orderToken && !oauthUser && (
            <p className="mb-4">
              <a href={`/api/discord/oauth/start?order_token=${encodeURIComponent(orderToken)}`} className="text-sm underline">
                Verify your Discord account to receive your license
              </a>
            </p>
          )}
          <br />
          <a href="#" className="btn btn-outline">Return to Store</a>
        </div>
      </div>
    )
  }

  // Handle empty cart
  if (checkoutItems.length === 0) {
    return (
      <div className="wrap py-12">
        <div className="panel p-12 text-center max-w-lg mx-auto">
          <h2 className="text-2xl font-bold mb-3">Your cart is empty</h2>
          <p className="muted mb-6">Add some items to your cart before checkout.</p>
          <a href="#" className="btn">Browse Products</a>
        </div>
      </div>
    )
  }

  const applyCoupon = async () => {
    if (!couponCode) return
    try {
      const result = await validateCoupon(couponCode)
      if (result.valid) {
        setDiscount(result.discount_percent || 0)
        setCouponValid(true)
      } else {
        setDiscount(0)
        setCouponValid(false)
      }
    } catch {
      setDiscount(0)
      setCouponValid(false)
    }
  }

  const runMemberCheck = async () => {
    const username = discord.trim()
    if (!username) { setMemberStatus('idle'); setMemberError(''); return }
    setMemberStatus('checking')
    setMemberError('')
    setNeedsJoin(false)
    try {
      const result = await checkMember(username)
      if (result.verified) {
        setMemberStatus('verified')
      } else if (result.error === 'bot_not_configured') {
        setMemberStatus('error')
        setMemberError(`Verification is not configured (${(result.missing || []).join(', ')})`)
      } else {
        setMemberStatus('not_found')
      }
    } catch {
      setMemberStatus('error')
      setMemberError('Verification failed. Please try again.')
    }
  }

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (processing) return // block double submits
    setOrderError('')
    setNeedsJoin(false)

    if (memberRequired && selectedMethod !== 'other' && memberStatus !== 'verified') {
      setOrderError('Verify your Discord username first.')
      return
    }

    if (selectedMethod === 'other') {
      if (settings.discord_invite) {
        window.open(settings.discord_invite, '_blank')
      } else {
        alert('Please configure Discord invite URL in admin panel first!')
      }
      return
    }

    setProcessing(true)

    try {
      // Upload payment receipt once for the whole checkout
      let proofUrl: string | undefined
      if (proofFile) {
        const { key } = await uploadProof(proofFile)
        proofUrl = `/api/proof/${key}`
      }

      // One order for the whole checkout — all cart items in a single
      // order_items set, one order number, one Discord message, one ticket.
      for (const item of checkoutItems) {
        if (!item.planId) throw new Error('Missing plan information. Please re-add the item to your cart.')
      }
      const order = await createOrder({
        items: checkoutItems.map(item => ({
          product_id: item.productId,
          plan_id: item.planId!,
          quantity: item.quantity,
        })),
        discord,
        payment_method: selectedMethod,
        tx_id: txid || undefined,
        coupon_code: couponCode?.trim() ? couponCode.trim() : undefined,
        amount: subtotal,
        proof_url: proofUrl,
      })

      setPlacedOrderId(order.order_number || order.order_id)
      setPlacedItems(checkoutItems)
      setOrderToken(order.order_token)
      setProcessing(false)
      setSuccess(true)
      clearCart()
      sessionStorage.removeItem('buy_now_item')
    } catch (err: any) {
      if (err.message === 'not_in_server') {
        setNeedsJoin(true)
      } else {
        setOrderError(err.message || 'Failed to create order. Please try again.')
      }
      setProcessing(false)
    }
  }

  const binanceAvailable = settings.binance_id
  const usdtAvailable = settings.usdt_address
  const memberRequired = settings.require_server_member === '1' || settings.require_server_member === 'true'
  const memberOk = !memberRequired || memberStatus === 'verified'
  const subtotal = checkoutItems.reduce((sum: number, item: CartItem) => sum + (item.price * item.quantity), 0)
  const discountAmount = subtotal * (discount / 100)
  const total = subtotal - discountAmount

  return (
    <div className="wrap py-12">
      <button 
        onClick={() => {
          if (source === 'cart') {
            window.location.hash = '#cart'
          } else {
            window.location.hash = '#'
          }
        }}
        className="muted flex items-center gap-2 hover:text-white transition-colors text-sm mb-8"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>
        {source === 'cart' ? 'Back to Cart' : 'Back to Products'}
      </button>
      <h1 className="text-3xl font-bold mb-8">Checkout</h1>
      
      <div className="grid lg:grid-cols-2 gap-8">
        <div className="space-y-6">
          <div className="panel p-6">
            <h2 className="text-xl font-bold mb-4">Order Summary</h2>
            <div className="space-y-3">
              {checkoutItems.map((item: CartItem, i: number) => (
                <div key={i} className="flex justify-between items-center py-2 border-b border-[var(--border)] last:border-0">
                  <div>
                    <p className="font-semibold">{item.name}</p>
                    <p className="muted text-sm">{item.duration} × {item.quantity}</p>
                  </div>
                  <p className="font-bold">${(item.price * item.quantity).toFixed(2)}</p>
                </div>
              ))}
            </div>
            <div className="divider"></div>
            
            {/* Coupon Section */}
            <div className="space-y-3 mb-4">
              <div className="flex gap-2">
                <input 
                  type="text" 
                  className="field flex-1" 
                  placeholder="Coupon code" 
                  value={couponCode}
                  onChange={(e) => setCouponCode(e.target.value)}
                />
                <button 
                  type="button"
                  className="btn btn-secondary py-3 px-4"
                  onClick={applyCoupon}
                >
                  Apply
                </button>
              </div>
              {couponValid === true && (
                <p className="text-green-400 text-sm">Coupon applied! {discount}% discount</p>
              )}
              {couponValid === false && (
                <p className="text-red-400 text-sm">Invalid or inactive coupon</p>
              )}
            </div>

            <div className="divider"></div>
            
            <div className="space-y-2">
              <div className="flex justify-between items-center">
                <span className="muted">Subtotal</span>
                <span>${subtotal.toFixed(2)}</span>
              </div>
              {discount > 0 && (
                <div className="flex justify-between items-center text-green-400">
                  <span>Discount ({discount}%)</span>
                  <span>-${discountAmount.toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between items-center">
                <span className="font-bold text-lg">Total</span>
                <span className="font-bold text-2xl text-gradient">${total.toFixed(2)}</span>
              </div>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="panel p-6 space-y-5">
            {/* Discord identity verification — required before license fulfillment */}
            <div className="panel p-4">
              {oauthUser ? (
                <p className="text-green-400 text-sm font-semibold">✓ Discord verified — {oauthUser.username}</p>
              ) : (
                <div className="space-y-2">
                  <p className="text-sm font-medium">Verify your Discord account</p>
                  <p className="muted text-xs">Required to receive your license key. We only read your basic profile.</p>
                  <a href="/api/discord/oauth/start" className="btn btn-secondary inline-block text-sm">
                    Verify with Discord
                  </a>
                </div>
              )}
            </div>

            {memberRequired && (
              <div className="space-y-3">
                <div>
                  <label className="block mb-2 font-medium">Discord Username</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      className="field flex-1"
                      placeholder="Your Discord username"
                      value={discord}
                      onChange={(e) => { setDiscord(e.target.value); setMemberStatus('idle'); setMemberError(''); setNeedsJoin(false) }}
                      required
                    />
                    <button
                      type="button"
                      className="btn btn-secondary px-5"
                      onClick={runMemberCheck}
                      disabled={memberStatus === 'checking' || !discord.trim()}
                    >
                      {memberStatus === 'checking' ? '...' : 'Check'}
                    </button>
                  </div>
                </div>
                {memberStatus === 'verified' && (
                  <p className="text-green-400 text-sm font-semibold">✓ Verified — you're in our server</p>
                )}
                {memberStatus === 'not_found' && (
                  <div className="panel p-4 text-center space-y-3 border-yellow-500/40">
                    <p className="font-semibold">Join our server first</p>
                    <p className="muted text-sm">Your Discord username must be a member of our Discord server to place this order.</p>
                    {settings.discord_invite && (
                      <a href={settings.discord_invite} target="_blank" rel="noopener noreferrer" className="btn inline-block">
                        Join Discord Server
                      </a>
                    )}
                    <button type="button" className="btn btn-outline w-full" onClick={runMemberCheck}>
                      Check again
                    </button>
                  </div>
                )}
                {memberStatus === 'error' && (
                  <p className="text-red-400 text-sm">{memberError || 'Verification failed. Please try again.'}</p>
                )}
              </div>
            )}

            {!memberOk && memberRequired && memberStatus !== 'not_found' && (
              <p className="muted text-sm text-center py-2">Verify your Discord username above to continue to payment.</p>
            )}

            <div className={!memberOk ? 'opacity-40 pointer-events-none select-none space-y-5' : 'space-y-5'}>
            <h2 className="text-xl font-bold">Payment Method</h2>

            <div className="space-y-3">
              {binanceAvailable && (
                <label className={`choice p-4 flex items-center gap-4 ${selectedMethod === 'binance' ? 'aria-pressed="true"' : ''}`}>
                  <input 
                    type="radio" 
                    name="method" 
                    value="binance" 
                    checked={selectedMethod === 'binance'}
                    onChange={(e) => setSelectedMethod(e.target.value)}
                    className="w-5 h-5"
                  />
                  <div className="flex items-center justify-center">
                    {settings.binance_icon_url ? (
                      <img src={settings.binance_icon_url} alt="Binance" className="w-8 h-8 object-contain" />
                    ) : (
                      <span className="text-2xl">🪙</span>
                    )}
                  </div>
                  <div className="flex-1">
                    <p className="font-semibold">Binance Pay</p>
                    <p className="muted text-sm">
                      Binance Pay ID:{' '}
                      <button
                        type="button"
                        className="font-mono text-white hover:text-[var(--primary)] transition-colors"
                        title="Click to copy"
                        onClick={(e) => { e.preventDefault(); navigator.clipboard?.writeText(settings.binance_id); (e.target as HTMLElement).textContent = 'Copied!' }}
                      >
                        {settings.binance_id}
                      </button>
                    </p>
                  </div>
                </label>
              )}
              
              {usdtAvailable && (
                <label className={`choice p-4 flex items-center gap-4 ${selectedMethod === 'usdt' ? 'aria-pressed="true"' : ''}`}>
                  <input 
                    type="radio" 
                    name="method" 
                    value="usdt" 
                    checked={selectedMethod === 'usdt'}
                    onChange={(e) => setSelectedMethod(e.target.value)}
                    className="w-5 h-5"
                  />
                  <div className="flex items-center justify-center">
                    {settings.usdt_icon_url ? (
                      <img src={settings.usdt_icon_url} alt="USDT" className="w-8 h-8 object-contain" />
                    ) : (
                      <span className="text-2xl">💵</span>
                    )}
                  </div>
                  <div className="flex-1">
                    <p className="font-semibold">USDT ({settings.usdt_network})</p>
                    <p className="muted text-sm">
                      Address:{' '}
                      <button
                        type="button"
                        className="font-mono text-white break-all hover:text-[var(--primary)] transition-colors text-left"
                        title="Click to copy"
                        onClick={(e) => { e.preventDefault(); navigator.clipboard?.writeText(settings.usdt_address); (e.target as HTMLElement).textContent = 'Copied!' }}
                      >
                        {settings.usdt_address}
                      </button>
                    </p>
                  </div>
                </label>
              )}
              
              {settings.discord_invite && (
                <label className={`choice p-4 flex items-center gap-4 ${selectedMethod === 'other' ? 'aria-pressed="true"' : ''}`}>
                  <input 
                    type="radio" 
                    name="method" 
                    value="other" 
                    checked={selectedMethod === 'other'}
                    onChange={(e) => setSelectedMethod(e.target.value)}
                    className="w-5 h-5"
                  />
                  <div className="flex items-center justify-center">
                    {settings.other_payment_icon_url ? (
                      <img src={settings.other_payment_icon_url} alt="Other Payment" className="w-8 h-8 object-contain" />
                    ) : (
                      <span className="text-2xl">💬</span>
                    )}
                  </div>
                  <div className="flex-1">
                    <p className="font-semibold">Other Payment</p>
                    <p className="muted text-sm">Contact us on Discord</p>
                  </div>
                </label>
              )}
            </div>

            {selectedMethod && selectedMethod !== 'other' && (
              <>
                {!memberRequired && (
                <div>
                  <label className="block mb-2 font-medium">Discord Username</label>
                  <input 
                    type="text" 
                    className="field" 
                    placeholder="Your Discord username" 
                    value={discord}
                    onChange={(e) => setDiscord(e.target.value)}
                    required
                  />
                </div>
                )}
                <div>
                  <label className="block mb-2 font-medium">Transaction ID</label>
                  <input 
                    type="text" 
                    className="field" 
                    placeholder="Your transaction ID" 
                    value={txid}
                    onChange={(e) => setTxid(e.target.value)}
                    required
                    minLength={8}
                  />
                </div>
                <div>
                  <label className="block mb-2 font-medium">Payment Proof (Screenshot)</label>
                  <input 
                    type="file" 
                    className="field" 
                    accept="image/*"
                    onChange={(e) => setProofFile(e.target.files?.[0] || null)}
                    required
                  />
                  <p className="muted text-sm mt-1">Upload a screenshot of your payment</p>
                </div>
              </>
            )}
            </div>

            {needsJoin && (
              <div className="panel p-6 text-center space-y-4 border-yellow-500/40">
                <p className="font-semibold text-lg">Join our server to continue</p>
                <p className="muted text-sm">Your Discord username must be a member of our Discord server to place this order.</p>
                {settings.discord_invite && (
                  <a href={settings.discord_invite} target="_blank" rel="noopener noreferrer" className="btn inline-block">
                    Join Discord Server
                  </a>
                )}
                <button type="button" className="btn btn-outline w-full" onClick={runMemberCheck}>
                  Check again
                </button>
              </div>
            )}
            {orderError && <p className="text-red-400 text-sm">{orderError}</p>}
            <button 
              type="submit" 
              className="btn w-full py-4 font-semibold text-lg" 
              disabled={processing || !selectedMethod || needsJoin || !memberOk}
            >
              {processing ? 'Processing...' : selectedMethod === 'other' ? 'Open Discord' : 'Complete Order'}
            </button>
          </form>
        </div>

        <div className="panel p-6 space-y-4">
          <h2 className="text-xl font-bold">Need Help?</h2>
          {settings.discord_invite && (
            <a href={settings.discord_invite} target="_blank" rel="noopener noreferrer" className="btn btn-outline w-full py-3 flex items-center justify-center gap-2">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>
              Join Discord
            </a>
          )}
        </div>
      </div>
    </div>
  )
}

function Footer({ settings }: any) {
  return (
    <footer className="border-t border-[var(--border)] mt-20">
      <div className="wrap py-12">
        <div className="grid md:grid-cols-4 gap-8">
          <div>
            <div className="flex items-center gap-3 mb-4">
              {settings.logo_url ? (
                <img src={settings.logo_url} alt="Logo" className="w-10 h-10 rounded-xl object-contain" />
              ) : (
                <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[var(--primary)] to-[var(--secondary)] flex items-center justify-center font-bold text-lg text-white">
                  R
                </div>
              )}
              <h3 className="text-xl font-bold tracking-tight">{settings.site_name || 'SpoFex'}</h3>
            </div>
            <p className="muted text-sm">Premium gaming cheats and spoofer. Instant delivery, secure payments, 24/7 support.</p>
          </div>
          <div>
            <h4 className="font-bold mb-4">Navigation</h4>
            <div className="space-y-2">
              <a href="#" className="nav-link block">Home</a>
              <a href="#products" className="nav-link block">Products</a>
              <a href="#cart" className="nav-link block">Cart</a>
            </div>
          </div>
          <div>
            <h4 className="font-bold mb-4">Support</h4>
            {settings.discord_invite && (
              <a href={settings.discord_invite} target="_blank" rel="noopener noreferrer" className="nav-link block">Discord</a>
            )}
            {settings.discord_username && (
              <p className="muted text-sm mt-2">Contact: {settings.discord_username}</p>
            )}
            <a href="#admin" className="nav-link block">Admin</a>
          </div>
          <div>
            <h4 className="font-bold mb-4">Legal</h4>
            <div className="space-y-2">
              <a href="#" className="nav-link block">Terms of Service</a>
              <a href="#" className="nav-link block">Privacy Policy</a>
            </div>
          </div>
        </div>
        <div className="divider"></div>
        <p className="muted text-sm text-center">© 2024 {settings.site_name || 'SpoFex'}. All rights reserved.</p>
      </div>
    </footer>
  )
}
