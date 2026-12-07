import { featureCount, type Product } from '../data/products'
import { ImageSlider } from './ImageSlider'

type Props = {
  product: Product
  onBuy: (product: Product) => void
}

export function ProductCard({ product, onBuy }: Props) {
  const outOfStock = product.stock <= 0
  const fromPrice = Math.min(...product.plans.map((plan) => plan.price))
  const preview = product.features.flatMap((group) => group.items).slice(0, 4)
  const extra = featureCount(product) - preview.length

  return (
    <article className="panel flex flex-col overflow-hidden transition-colors duration-200 hover:border-[#3d3a36]">
      {product.images.length > 0 && (
        <ImageSlider images={product.images} alt={product.name} />
      )}
      <div className="flex flex-1 flex-col p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-[1.25rem] leading-tight font-medium tracking-tight text-ink">
            <a href={`#product/${product.id}`} className="hover:text-accent">
              {product.name}
            </a>
          </h3>
          <span
            className={`shrink-0 pt-1 text-[11px] tracking-wide uppercase ${
              outOfStock ? 'text-muted' : 'text-accent'
            }`}
          >
            {outOfStock ? 'Sold out' : 'In stock'}
          </span>
        </div>
        {product.bio !== '' && (
          <p className="mt-2.5 text-[13px] leading-relaxed text-muted">{product.bio}</p>
        )}
        {preview.length > 0 && (
          <ul className="mt-4 flex flex-wrap gap-1.5">
            {preview.map((item) => (
              <li
                key={item}
                className="rounded-md border border-line bg-bg/50 px-2 py-1 text-[11px] text-muted"
              >
                {item}
              </li>
            ))}
            {extra > 0 && (
              <li className="rounded-md px-2 py-1 text-[11px] text-muted">+{extra}</li>
            )}
          </ul>
        )}
        <p className="mt-4 text-[15px] text-ink">
          From <span className="text-accent">${fromPrice}</span>
        </p>
        <p className="mt-1 text-[12px] text-muted">
          {product.sold} sold
          {!outOfStock && (
            <>
              <span className="mx-2 text-line">/</span>
              {product.stock} left
            </>
          )}
        </p>
        <div className="mt-auto grid grid-cols-2 gap-2 pt-4">
          <a href={`#product/${product.id}`} className="btn btn-full">
            Details
          </a>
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
