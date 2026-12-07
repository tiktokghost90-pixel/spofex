import { useState } from 'react'
import { featureCount, type Product } from '../data/products'
import { ImageSlider } from './ImageSlider'

type Props = {
  product: Product
  onBuy: (product: Product) => void
}

const NAV = [
  { id: 'overview', label: 'Overview' },
  { id: 'gallery', label: 'Gallery' },
  { id: 'features', label: 'Full feature list' },
  { id: 'requirements', label: 'Requirements & FAQ' },
]

function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

export function ProductPage({ product, onBuy }: Props) {
  const outOfStock = product.stock <= 0
  const fromPrice = Math.min(...product.plans.map((plan) => plan.price))
  const totalFeatures = featureCount(product)
  const [openGroup, setOpenGroup] = useState(0)
  const [openFaq, setOpenFaq] = useState<number | null>(0)

  const nav = NAV.filter((item) => item.id !== 'gallery' || product.images.length > 0)

  return (
    <article>
      <section id="overview" className="wrap scroll-mt-28 pt-10 pb-6">
        <a href="#products" className="link-quiet text-[12px]">
          ← Products
        </a>
        <div className="mt-5 flex flex-wrap items-end justify-between gap-4">
          <div className="max-w-xl">
            <p className="text-[12px] font-medium tracking-[0.16em] text-accent uppercase">
              Rob Run
            </p>
            <h1 className="mt-2 text-[2rem] leading-tight font-medium tracking-tight sm:text-[2.35rem]">
              {product.name}
            </h1>
            {product.bio !== '' && (
              <p className="mt-3 text-[15px] leading-relaxed text-muted">{product.bio}</p>
            )}
            <p className="mt-4 text-[14px] text-ink">
              From <span className="text-accent">${fromPrice}</span>
              <span className="mx-2 text-line">·</span>
              <span className="text-muted">{product.plans.map((plan) => plan.label).join(' / ')}</span>
            </p>
          </div>
          <button
            type="button"
            disabled={outOfStock}
            onClick={() => onBuy(product)}
            className={`btn ${outOfStock ? '' : 'btn-primary'}`}
          >
            {outOfStock ? 'Sold out' : 'Buy'}
            {!outOfStock && <span aria-hidden>→</span>}
          </button>
        </div>
      </section>

      <div className="sticky top-[53px] z-30 border-y border-line bg-bg/90 backdrop-blur-md">
        <div className="wrap flex items-center justify-between gap-4 overflow-x-auto py-3">
          <nav className="flex items-center gap-5 text-[13px] whitespace-nowrap">
            {nav.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => scrollToSection(item.id)}
                className="link-quiet"
              >
                {item.label}
              </button>
            ))}
          </nav>
          <button
            type="button"
            disabled={outOfStock}
            onClick={() => onBuy(product)}
            className="link-quiet hidden shrink-0 text-[13px] sm:inline-flex"
          >
            Buy →
          </button>
        </div>
      </div>

      {product.images.length > 0 && (
        <section id="gallery" className="wrap scroll-mt-28 py-10">
          <h2 className="text-[1.45rem] font-medium tracking-tight">Gallery</h2>
          <div className="panel mt-5 overflow-hidden">
            <ImageSlider images={product.images} alt={product.name} />
          </div>
        </section>
      )}

      <section id="features" className="wrap scroll-mt-28 py-6">
        <h2 className="text-[1.45rem] font-medium tracking-tight">Full feature list</h2>
        <div className="panel mt-5 overflow-hidden">
          <div className="grid md:grid-cols-[13.5rem_1fr]">
            <aside className="flex gap-1 overflow-x-auto border-b border-line p-2 md:flex-col md:border-r md:border-b-0 md:p-3">
              {product.features.map((group, index) => {
                const active = index === openGroup
                return (
                  <button
                    key={group.name}
                    type="button"
                    onClick={() => setOpenGroup(index)}
                    className={`flex min-w-[7.5rem] items-center justify-between rounded-lg px-3 py-2.5 text-left text-[13px] transition-colors ${
                      active
                        ? 'bg-panel-2 text-ink'
                        : 'text-muted hover:bg-panel-2/60 hover:text-ink'
                    }`}
                  >
                    <span>{group.name}</span>
                    <span className="text-[12px] text-muted">{group.items.length}</span>
                  </button>
                )
              })}
            </aside>

            <div className="min-w-0">
              {product.features.map((group, index) => {
                const open = index === openGroup
                return (
                  <div key={group.name} className="border-b border-line last:border-b-0">
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => setOpenGroup(index)}
                      className="flex w-full items-center justify-between px-5 py-4 text-left"
                    >
                      <span className="text-[15px] font-medium tracking-tight">{group.name}</span>
                      <span className="flex items-center gap-3 text-[12px] text-muted">
                        {group.items.length}
                        <span className="text-[11px]">{open ? '▴' : '▾'}</span>
                      </span>
                    </button>
                    {open && (
                      <ul className="grid gap-x-6 gap-y-3 px-5 pb-5 sm:grid-cols-2 lg:grid-cols-3">
                        {group.items.map((item) => (
                          <li key={item} className="flex items-start gap-2 text-[13.5px] text-ink/90">
                            <CheckIcon />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
        <p className="mt-3 text-[12px] text-muted">{totalFeatures} features listed</p>
      </section>

      <section id="requirements" className="wrap scroll-mt-28 grid gap-4 py-10 md:grid-cols-2">
        <div>
          <h2 className="flex items-center gap-2.5 text-[1.35rem] font-medium tracking-tight">
            <span className="grid h-8 w-8 place-items-center rounded-lg border border-line bg-panel text-[13px] text-muted">
              ⌂
            </span>
            System requirements
          </h2>
          <dl className="panel mt-4 divide-y divide-line overflow-hidden">
            {product.requirements.map((row) => (
              <div key={row.label} className="flex items-center justify-between gap-4 px-4 py-3.5">
                <dt className="text-[13px] text-muted">{row.label}</dt>
                <dd className="text-[13px] text-ink">{row.value}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div>
          <h2 className="flex items-center gap-2.5 text-[1.35rem] font-medium tracking-tight">
            <span className="grid h-8 w-8 place-items-center rounded-lg border border-line bg-panel text-[13px] text-muted">
              ?
            </span>
            Frequently asked questions
          </h2>
          <div className="panel mt-4 overflow-hidden">
            {product.faq.map((item, index) => {
              const open = openFaq === index
              return (
                <div key={item.q} className="border-b border-line last:border-b-0">
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setOpenFaq(open ? null : index)}
                    className="flex w-full items-center justify-between gap-4 px-4 py-3.5 text-left"
                  >
                    <span className="text-[13.5px]">{item.q}</span>
                    <span className="text-muted">{open ? '–' : '+'}</span>
                  </button>
                  {open && (
                    <p className="px-4 pb-4 text-[13px] leading-relaxed text-muted">{item.a}</p>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </section>
    </article>
  )
}

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent"
      aria-hidden
    >
      <path
        d="M3.2 8.2 6.4 11.3 12.8 4.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
