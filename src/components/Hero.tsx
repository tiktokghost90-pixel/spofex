import { STORE_BIO, STORE_NOTE } from '../data/config'

export function Hero() {
  return (
    <section className="wrap pt-16 pb-10">
      <p className="text-[12px] font-medium tracking-[0.16em] text-accent uppercase">
        Private store
      </p>
      <h1 className="mt-3 max-w-lg text-[1.95rem] leading-[1.15] font-medium tracking-tight text-ink sm:text-[2.2rem]">
        {STORE_BIO}
      </h1>
      <p className="mt-4 max-w-md text-[14.5px] leading-relaxed text-muted">{STORE_NOTE}</p>
      <a href="#products" className="btn btn-primary mt-8">
        See products
        <span aria-hidden>→</span>
      </a>
    </section>
  )
}
