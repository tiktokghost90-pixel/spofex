import { STORE_NAME } from '../data/config'

const links = [
  { href: '#products', label: 'Products' },
  { href: '#payment', label: 'Payment' },
  { href: '#contact', label: 'Contact' },
]

export function Header() {
  return (
    <header className="sticky top-0 z-40 border-b border-line/80 bg-bg/88 backdrop-blur-md">
      <div className="wrap flex items-center justify-between py-3.5">
        <a href="#top" className="flex items-center gap-2 text-sm font-medium tracking-tight text-ink">
          <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden />
          {STORE_NAME}
        </a>
        <nav className="flex items-center gap-4 text-[13px] sm:gap-6">
          {links.map((link) => (
            <a key={link.href} href={link.href} className="link-quiet">
              {link.label}
            </a>
          ))}
        </nav>
      </div>
    </header>
  )
}
