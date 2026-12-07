import { copyText, DISCORD_USERNAME, openDiscord } from '../data/config'
import type { Plan, Product } from '../data/products'
import { ImageSlider } from './ImageSlider'
import { useEffect } from 'react'

type Props = {
  product: Product
  onClose: () => void
  onCopied: (message: string) => void
}

export function PlanModal({ product, onClose, onCopied }: Props) {
  const bio = product.bio

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }

    document.addEventListener('keydown', onKey)
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = previous
    }
  }, [onClose])

  async function selectPlan(plan: Plan) {
    const message = `Hi, I want ${product.name} - ${plan.label} ($${plan.price})`
    try {
      await copyText(message)
      onCopied('Message copied, paste it in Discord')
    } catch {
      // Still open Discord if clipboard is blocked.
    }
    window.setTimeout(() => openDiscord(), 200)
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/80 px-4 py-8"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="plan-modal-title"
        className="w-full max-w-md overflow-hidden rounded-2xl border border-line bg-bg shadow-[0_24px_80px_rgba(0,0,0,0.45)]"
        onClick={(event) => event.stopPropagation()}
      >
        {product.images.length > 0 && (
          <ImageSlider images={product.images} alt={product.name} />
        )}
        <div className="p-5">
          <div className="flex items-start justify-between gap-4">
            <h2
              id="plan-modal-title"
              className="text-[1.25rem] leading-tight font-medium tracking-tight text-ink"
            >
              {product.name}
            </h2>
            <button type="button" onClick={onClose} className="link-quiet text-[13px]">
              Close
            </button>
          </div>
          {bio !== '' && (
            <p className="mt-2 text-[13px] leading-relaxed whitespace-pre-wrap text-muted">
              {bio}
            </p>
          )}
          <p className="mt-3 text-[13px] leading-relaxed text-muted">
            Pick a plan. If Discord does not open, add {DISCORD_USERNAME}.
          </p>
          <ul className="mt-5 divide-y divide-line border-y border-line">
            {product.plans.map((plan) => (
              <li
                key={plan.label}
                className="flex items-center justify-between gap-3 py-3.5"
              >
                <div>
                  <p className="text-[14px] text-ink">{plan.label}</p>
                  <p className="mt-0.5 text-[13px] text-accent">${plan.price}</p>
                </div>
                <button type="button" onClick={() => selectPlan(plan)} className="btn btn-primary">
                  Buy
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}
