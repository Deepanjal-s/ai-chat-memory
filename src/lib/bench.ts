/**
 * Runs a benchmark conversation through the app's real import pipeline and search, and returns the
 * app's ranking of the conversation's messages. Shared by scripts/bench-rankings.ts (rankings files for
 * memory-recall-bench) and tests/retrieval.test.ts (the retrieval regression check).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { openDb } from './db/client'
import { embedPendingChunks, type EmbeddingProvider } from './indexing/embeddings'
import { registerUpload, runImport } from './importer/import'
import { search } from './search'
import { setSetting, type StoreMode } from './settings'
import type { Reranker } from './rerank'

export interface BenchMessage { id: string; role: string; content: string }
export interface BenchSession { id: string; messages: BenchMessage[] }
export interface BenchConversation { id: string; question: string; sessions: BenchSession[] }

/** One session → one conversation in the exact shape of ChatGPT's conversations.json (a linear thread). */
export function toChatGpt(session: BenchSession, index: number) {
  const base = 1_700_000_000 + index * 86_400
  const mapping: Record<string, unknown> = { root: { id: 'root', parent: null, children: [] as string[], message: null } }
  let parent = 'root'
  session.messages.forEach((m, i) => {
    mapping[m.id] = {
      id: m.id,
      parent,
      children: [],
      message: {
        id: m.id,
        author: { role: m.role === 'assistant' ? 'assistant' : 'user', name: null, metadata: {} },
        create_time: base + i * 30,
        content: { content_type: 'text', parts: [m.content] },
        metadata: {},
        recipient: 'all',
      },
    }
    ;(mapping[parent] as { children: string[] }).children.push(m.id)
    parent = m.id
  })
  return {
    title: `Session ${session.id}`,
    create_time: base,
    update_time: base + session.messages.length * 30,
    mapping,
    current_node: parent,
    conversation_id: `bench-${session.id}`,
    id: `bench-${session.id}`,
    is_archived: false,
    moderation_results: [],
  }
}

export interface RankedMessage {
  id: string
  /** The text as it is stored; with 'essential' this can be a part of the original. */
  text: string
}

/**
 * Fresh in-memory database, each session imported as one ChatGPT conversation, then the question run
 * through `search()`. Returns the found messages, best first. With a provider, chunks are embedded
 * first and search runs as the app does with semantic search enabled.
 */
export async function rankMessages(
  conv: BenchConversation,
  workDir: string,
  provider: EmbeddingProvider | null = null,
  reranker: Reranker | null = null,
  rerankTopN = 30,
  mode: StoreMode = 'everything',
): Promise<RankedMessage[]> {
  const db = await openDb({ embeddingDim: provider?.dim ?? 8 })
  try {
    await setSetting(db, 'store_mode', mode)
    const file = path.join(workDir, `${crypto.randomUUID()}.json`)
    const body = JSON.stringify(conv.sessions.map(toChatGpt))
    fs.writeFileSync(file, body)
    const { batchId } = await registerUpload(db, {
      tempPath: file,
      originalFilename: 'conversations.json',
      sha256: crypto.createHash('sha256').update(body).digest('hex'),
      size: Buffer.byteLength(body),
      sourceLabel: 'bench',
      rawDir: path.join(workDir, 'raw'),
      origin: 'cli',
    })
    await runImport(db, batchId)
    if (provider) await embedPendingChunks(db, provider, { batchSize: 32 })
    const { hits, semanticError, rerankError } = await search(db, { q: conv.question, limit: 200 }, provider, reranker, rerankTopN)
    if (semanticError) throw new Error(`semantic search failed: ${semanticError}`)
    if (rerankError) throw new Error(`rerank failed: ${rerankError}`)
    if (!hits.length) return []
    const rows = await db.query<{ db_id: number; id: string; text: string }>(
      'SELECT id AS db_id, node_external_id AS id, content_text AS text FROM messages WHERE id = ANY($1::int[])',
      [hits.map((h) => h.messageId)],
    )
    const found = new Map(rows.map((r) => [r.db_id, { id: r.id, text: r.text }]))
    return hits.map((h) => found.get(h.messageId)).filter((x): x is RankedMessage => !!x)
  } finally {
    await db.close()
  }
}

/** Like rankMessages, but only the benchmark message ids. */
export async function rankConversation(...args: Parameters<typeof rankMessages>): Promise<string[]> {
  return (await rankMessages(...args)).map((m) => m.id)
}

/** Settings that change what `rankConversation` returns; saved next to a rankings file so a resume can't mix runs. */
export interface BenchSettings {
  embed: boolean
  rerank: boolean
  rerankerModel: string | null
  topN: number | null
  userBoost: number | null
  /** sha256 of the input conversations file. */
  input: string
}

export function benchSettings(s: BenchSettings): BenchSettings & { version: 1 } {
  return { version: 1, ...s }
}

/** Why rows saved with `saved` settings can't be reused under `current`, or null when they can. */
export function resumeMismatch(saved: unknown, current: BenchSettings & { version: 1 }): string | null {
  if (!saved || typeof saved !== 'object') return 'no saved settings for the existing rows (made by an older version?)'
  const s = saved as Record<string, unknown>
  const diffs = (Object.keys(current) as (keyof typeof current)[])
    .filter((k) => s[k] !== current[k])
    .map((k) => `${k} was ${JSON.stringify(s[k])}, now ${JSON.stringify(current[k])}`)
  return diffs.length ? `settings differ (${diffs.join('; ')})` : null
}

/**
 * Takes ranked messages in order until a token budget is full (~4 characters per token, the same
 * estimate memory-recall-bench uses); a message that doesn't fit is skipped. Returns the ids taken.
 */
export function packBudget(ranked: string[], lengths: Map<string, number>, budgetTokens: number, maxHits?: number): Set<string> {
  const taken = new Set<string>()
  let used = 0
  for (const id of ranked) {
    const cost = Math.max(1, Math.ceil((lengths.get(id) ?? 0) / 4))
    if (used + cost > budgetTokens) continue
    taken.add(id)
    used += cost
    if (taken.size === maxHits) break
  }
  return taken
}
