import { useState } from 'react'

type Props = {
  images: string[]
  alt: string
}

export function ImageSlider({ images, alt }: Props) {
  const [index, setIndex] = useState(0)
  const total = images.length

  if (total === 0) return null

  const go = (next: number) => setIndex((next + total) % total)

  return (
    <div className="relative border-b border-line bg-[#131211]">
      <img
        src={images[index]}
        alt={alt}
        className={`aspect-[16/10] w-full object-cover ${total > 1 ? 'cursor-pointer' : ''}`}
        onClick={total > 1 ? () => go(index + 1) : undefined}
      />
      {total > 1 && (
        <>
          <button
            type="button"
            className="absolute top-1/2 left-2 -translate-y-1/2 rounded-lg border border-line bg-bg/90 px-2 py-1 text-[16px] leading-none text-ink backdrop-blur-sm hover:border-accent hover:text-accent"
            aria-label="Previous image"
            onClick={(event) => {
              event.stopPropagation()
              go(index - 1)
            }}
          >
            ‹
          </button>
          <button
            type="button"
            className="absolute top-1/2 right-2 -translate-y-1/2 rounded-lg border border-line bg-bg/90 px-2 py-1 text-[16px] leading-none text-ink backdrop-blur-sm hover:border-accent hover:text-accent"
            aria-label="Next image"
            onClick={(event) => {
              event.stopPropagation()
              go(index + 1)
            }}
          >
            ›
          </button>
          <span className="absolute right-2 bottom-2 rounded-md border border-line bg-bg/90 px-1.5 py-0.5 text-[11px] text-muted backdrop-blur-sm">
            {index + 1}/{total}
          </span>
        </>
      )}
    </div>
  )
}
