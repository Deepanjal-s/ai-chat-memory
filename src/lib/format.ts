const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const dateTimeFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

export const fmtDate = (iso: string | null | undefined) => (iso ? dateFmt.format(new Date(iso)) : '—')
export const fmtDateTime = (iso: string | null | undefined) => (iso ? dateTimeFmt.format(new Date(iso)) : '—')
export const fmtNum = (n: number | null | undefined) => (n ?? 0).toLocaleString('en-GB')

export function fmtBytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n.toFixed(i ? 1 : 0)} ${units[i]}`
}

export const fmtShare = (part: number, whole: number) => `${whole ? Math.round((100 * part) / whole) : 100}%`

export const ROLE_LABEL: Record<string, string> = {
  user: 'You',
  assistant: 'ChatGPT',
  system: 'System',
  tool: 'Tool',
}

/** Why a message is not stored word for word. The rule is in src/lib/importer/sift.ts. */
export const STORED_WHY: Record<string, string> = {
  mine: 'Shortened: the first 400 words of a long message',
  topic: 'Shortened: the first 25 words of a general question',
  gist: 'Shortened: an outline of the reply',
  small: 'Not stored: small talk',
  again: 'Not stored: the same message is earlier in this chat',
}
