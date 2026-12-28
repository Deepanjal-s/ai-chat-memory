import crypto from 'node:crypto'

export function sha256(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

/** Fingerprint of a message text that ignores differences in white space, as between an export and a live capture. */
export function textHash(text: string): string {
  return sha256(text.replace(/\s+/g, ' ').trim()).slice(0, 32)
}

/** JSON with object keys sorted, so the same content always hashes the same regardless of key order. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`
}
