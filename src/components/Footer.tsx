import { DISCORD_USERNAME, STORE_NAME } from '../data/config'

export function Footer() {
  return (
    <footer className="border-t border-line">
      <div className="wrap flex items-center justify-between py-7 text-[12px] text-muted">
        <span>
          {STORE_NAME}
          <span className="mx-2 text-line">·</span>
          {DISCORD_USERNAME}
        </span>
        <span>{new Date().getFullYear()}</span>
      </div>
    </footer>
  )
}
