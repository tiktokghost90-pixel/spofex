import {
  copyText,
  DISCORD_ID,
  DISCORD_URL,
  DISCORD_USERNAME,
} from '../data/config'

type Props = {
  onCopied: (message: string) => void
}

export function Contact({ onCopied }: Props) {
  async function copy(value: string, message: string) {
    try {
      await copyText(value)
      onCopied(message)
    } catch {
      // Ignore clipboard errors.
    }
  }

  return (
    <section id="contact" className="wrap scroll-mt-16 border-t border-line py-14">
      <h2 className="text-[13px] font-medium tracking-[0.14em] text-muted uppercase">
        Contact
      </h2>
      <p className="mt-4 max-w-lg text-[15px] leading-relaxed text-ink">
        Want a key or got a question? Message me on Discord. If the button does
        not open, add me by username or ID.
      </p>
      <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" className="btn btn-primary mt-6">
        Open Discord
      </a>
      <div className="panel mt-7 max-w-md overflow-hidden">
        <div className="flex items-center justify-between gap-4 border-b border-line px-4 py-3.5">
          <div>
            <p className="text-[11px] tracking-wide text-muted uppercase">Username</p>
            <p className="mt-1 text-[14px] text-ink">{DISCORD_USERNAME}</p>
          </div>
          <button
            type="button"
            onClick={() => copy(DISCORD_USERNAME, 'Username copied')}
            className="btn"
          >
            Copy
          </button>
        </div>
        <div className="flex items-center justify-between gap-4 border-b border-line px-4 py-3.5">
          <div>
            <p className="text-[11px] tracking-wide text-muted uppercase">Discord ID</p>
            <p className="mt-1 font-mono text-[13px] text-ink">{DISCORD_ID}</p>
          </div>
          <button
            type="button"
            onClick={() => copy(DISCORD_ID, 'ID copied')}
            className="btn"
          >
            Copy
          </button>
        </div>
      </div>
    </section>
  )
}
