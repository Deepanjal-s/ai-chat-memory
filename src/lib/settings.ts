import crypto from 'node:crypto'
import type { Queryable } from './db/client'
import { sha256 } from './hash'

export async function getSetting<T>(q: Queryable, key: string, fallback: T): Promise<T> {
  const [row] = await q.query<{ value: T }>('SELECT value FROM settings WHERE key = $1', [key])
  return row ? row.value : fallback
}

export async function setSetting(q: Queryable, key: string, value: unknown): Promise<void> {
  await q.query(
    'INSERT INTO settings(key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
    [key, JSON.stringify(value)],
  )
}

/** Live capture is off until the owner turns it on (see the terms-of-service note in Settings). */
export const captureEnabled = (q: Queryable) => getSetting<boolean>(q, 'capture_enabled', false)

/** What imports and live captures store of a chat: every word, or only the essential text (src/lib/importer/sift.ts). */
export const STORE_MODES = ['everything', 'essential'] as const
export type StoreMode = (typeof STORE_MODES)[number]
export const storeMode = (q: Queryable) => getSetting<StoreMode>(q, 'store_mode', 'everything')

// ---- Tokens for programs that are not signed in (only a SHA-256 of each token is stored) -----------

/** What a token may do. 'capture': the browser extension sends chats. 'read': another AI tool searches this memory. */
export type TokenScope = 'capture' | 'read'
const TOKEN_KINDS = {
  capture: { prefix: 'aim_', label: 'Browser extension' },
  read: { prefix: 'aimr_', label: 'AI tool' },
} as const

export async function createExtensionToken(q: Queryable, label: string, scope: TokenScope = 'capture'): Promise<{ id: number; token: string }> {
  const token = `${TOKEN_KINDS[scope].prefix}${crypto.randomBytes(32).toString('base64url')}`
  const [row] = await q.query<{ id: number }>('INSERT INTO extension_tokens(label, token_hash, scope) VALUES ($1, $2, $3) RETURNING id', [
    label.slice(0, 100) || TOKEN_KINDS[scope].label,
    sha256(token),
    scope,
  ])
  return { id: row.id, token }
}

/** The stored scope decides, not the prefix, so a token can never do what the other kind may do. */
export async function verifyToken(q: Queryable, authorization: string | null, scope: TokenScope): Promise<{ id: number; label: string } | null> {
  const token = authorization?.match(/^Bearer\s+(aimr?_[A-Za-z0-9_-]{20,})$/)?.[1]
  if (!token) return null
  const [row] = await q.query<{ id: number; label: string }>(
    'UPDATE extension_tokens SET last_used_at = now() WHERE token_hash = $1 AND scope = $2 AND revoked_at IS NULL RETURNING id, label',
    [sha256(token), scope],
  )
  return row ?? null
}

export async function verifyExtensionToken(q: Queryable, authorization: string | null): Promise<number | null> {
  return (await verifyToken(q, authorization, 'capture'))?.id ?? null
}

export async function revokeExtensionToken(q: Queryable, id: number): Promise<void> {
  await q.query('UPDATE extension_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [id])
}
