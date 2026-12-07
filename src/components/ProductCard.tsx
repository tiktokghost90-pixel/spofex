import type { Product } from '../data/products'
import { ImageSlider } from './ImageSlider'

type Props = {
  product: Product
  onBuy: (product: Product) => void
}

export function ProductCard({ product, onBuy }: Props) {
  const outOfStock = product.stock <= 0
  const bio = product.bio
  const fromPrice = Math.min(...product.plans.map((plan) => plan.price))
  const labels = product.plans.map((plan) => plan.label).join(' / ')

  return (
    <article className="flex flex-col border border-line bg-panel transition-colors duration-200 hover:border-[#3d3a36]">
      {product.images.length > 0 && (
        <ImageSlider images={product.images} alt={product.name} />
      )}
      <div className="flex flex-1 flex-col p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-[1.3rem] leading-tight font-medium tracking-tight text-ink">
            {product.name}
          </h3>
          <span
            className={`shrink-0 pt-1 text-[11px] tracking-wide uppercase ${
              outOfStock ? 'text-muted' : 'text-accent'
            }`}
          >
            {outOfStock ? 'Sold out' : 'In stock'}
          </span>
        </div>
        {bio !== '' && (
          <p className="mt-2.5 text-[13px] leading-relaxed whitespace-pre-wrap text-muted">
            {bio}
          </p>
        )}
        <p className="mt-4 text-[15px] text-ink">
          From <span className="text-accent">${fromPrice}</span>
        </p>
        <p className="mt-1 text-[12px] text-muted">{labels}</p>
        <p className="mt-3 text-[12px] text-muted">
          {product.sold} sold
          {!outOfStock && (
            <>
              <span className="mx-2 text-line">/</span>
              {product.stock} left
            </>
          )}
        </p>
        <div className="mt-auto pt-4">
          <button
            type="button"
            disabled={outOfStock}
            onClick={() => onBuy(product)}
            className={`btn btn-full ${outOfStock ? '' : 'btn-primary'}`}
          >
            {outOfStock ? 'Unavailable' : 'Buy'}
          </button>
        </div>
      </div>
    </article>
  )
}
