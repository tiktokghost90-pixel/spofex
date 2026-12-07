export const STORE_NAME = 'Spofex'

export const STORE_BIO = 'Rob Run spoofers and cheats.'

export const STORE_NOTE =
  'Message me on Discord if you want a key. Payment is private, after we talk. Nothing is paid on this page.'

export const DISCORD_ID = '846425708423282708'
export const DISCORD_USERNAME = 'frank.klop'

export const DISCORD_URL = `https://discord.com/users/${DISCORD_ID}`

export function openDiscord() {
  window.open(DISCORD_URL, '_blank', 'noopener,noreferrer')
}

export async function copyText(text: string) {
  await navigator.clipboard.writeText(text)
}
