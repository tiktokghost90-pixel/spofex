const methods = [
  { name: 'Binance', recommended: true },
  { name: 'GCash', recommended: false },
  { name: 'Apple Pay', recommended: false },
  { name: 'Credit Card', recommended: false },
  { name: 'Bank Account', recommended: false },
  { name: 'PayPal', recommended: false },
  { name: 'etc.', recommended: false, muted: true },
]

export function Payment() {
  return (
    <section id="payment" className="wrap scroll-mt-16 border-t border-line py-14">
      <h2 className="text-[13px] font-medium tracking-[0.14em] text-muted uppercase">
        Payment
      </h2>
      <div className="mt-5 flex flex-wrap gap-2">
        {methods.map((method) => (
          <span
            key={method.name}
            className={
              method.recommended
                ? 'inline-flex items-center gap-2 rounded-lg border border-accent bg-accent/10 px-2.5 py-1.5 text-[13px] text-accent'
                : method.muted
                  ? 'rounded-lg border border-line px-2.5 py-1.5 text-[13px] text-muted/70'
                  : 'rounded-lg border border-line px-2.5 py-1.5 text-[13px] text-ink'
            }
          >
            {method.name}
            {method.recommended && (
              <span className="text-[11px] tracking-wide text-accent/80 uppercase">
                Recommended
              </span>
            )}
          </span>
        ))}
      </div>
      <p className="mt-5 max-w-lg text-[13px] leading-relaxed text-muted">
        More payment methods available, just ask on Discord. Payment is arranged
        privately after you contact me. Do not send anything until I confirm.
      </p>
    </section>
  )
}
