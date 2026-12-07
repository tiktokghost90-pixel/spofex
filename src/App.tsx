import { useEffect, useState } from 'react'
import { Contact } from './components/Contact'
import { Footer } from './components/Footer'
import { Header } from './components/Header'
import { Hero } from './components/Hero'
import { Payment } from './components/Payment'
import { PlanModal } from './components/PlanModal'
import { ProductCard } from './components/ProductCard'
import { PRODUCTS, type Product } from './data/products'

export default function App() {
  const [selected, setSelected] = useState<Product | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 2500)
    return () => window.clearTimeout(timer)
  }, [toast])

  return (
    <div id="top" className="min-h-svh bg-bg text-ink">
      <Header />
      <main>
        <Hero />
        <section id="products" className="wrap scroll-mt-16 pb-4">
          <div className="flex items-end justify-between gap-4">
            <h2 className="text-[13px] font-medium tracking-[0.14em] text-muted uppercase">
              Products
            </h2>
            <p className="text-[12px] text-muted">{PRODUCTS.length} available</p>
          </div>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            {PRODUCTS.map((product) => (
              <ProductCard
                key={product.id}
                product={product}
                onBuy={setSelected}
              />
            ))}
          </div>
        </section>
        <Payment />
        <Contact onCopied={setToast} />
      </main>
      <Footer />
      {selected && (
        <PlanModal
          product={selected}
          onClose={() => setSelected(null)}
          onCopied={setToast}
        />
      )}
      {toast && (
        <div
          role="status"
          className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 border border-accent/40 bg-panel px-3.5 py-2 text-[13px] text-ink shadow-[0_12px_40px_rgba(0,0,0,0.35)]"
        >
          {toast}
        </div>
      )}
    </div>
  )
}
