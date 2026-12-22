import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import yazl from 'yazl'
import { getLlm, type Llm } from '../src/lib/ai/llm'
import { openDb, type Db } from '../src/lib/db/client'
import { generateDocument } from '../src/lib/documents/generate'
import { sha256 } from '../src/lib/hash'
import { registerUpload, runImport } from '../src/lib/importer/import'
import { answerQuestion } from '../src/lib/qa'
import { search } from '../src/lib/search'
import { flushTraces, MAX_TRACES, recall, recentTraces, step } from '../src/lib/trace'
import { conversation, t } from './fixtures/build-export'

const QUESTION = 'Which zebrafish database did we choose?'
let db: Db
let dir: string

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-trace-'))
  db = await openDb({ embeddingDim: 8 })
  const convs = [
    conversation({
      id: 'c1-aaaaaaaa',
      title: 'Quokka planning',
      create: t('2026-03-01T10:00:00Z'),
      update: t('2026-03-01T10:30:00Z'),
      current: 'a1',
      messages: [
        { id: 'r1', parent: null },
        { id: 'u1', parent: 'r1', role: 'user', text: 'The zebrafish database will be PostgreSQL.', time: t('2026-03-01T10:00:00Z') },
        { id: 'a1', parent: 'u1', role: 'assistant', text: 'Noted: zebrafish uses the PostgreSQL database.', time: t('2026-03-01T10:00:20Z') },
      ],
    }),
  ]
  const file = path.join(dir, 'export.zip')
  const zip = new yazl.ZipFile()
  zip.addBuffer(Buffer.from(JSON.stringify(convs)), 'conversations.json')
  zip.addBuffer(Buffer.from('<html></html>'), 'chat.html')
  zip.end()
  await new Promise<void>((res, rej) => zip.outputStream.pipe(fs.createWriteStream(file)).on('close', res).on('error', rej))
  const buf = fs.readFileSync(file)
  const { batchId } = await registerUpload(db, { tempPath: file, originalFilename: 'export.zip', sha256: sha256(buf), size: buf.length, sourceLabel: 'ChatGPT', rawDir: path.join(dir, 'raw') })
  await runImport(db, batchId)
})
let testNo = 0
beforeEach(() => {
  // A new endpoint value gives every test its own, empty trace store.
  vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', `http://127.0.0.1:9/${testNo++}`)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
afterAll(async () => {
  await db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

const embedder = { name: 'toy', external: false, model: 'toy-1', dim: 8, embed: async (texts: string[]) => texts.map(() => [1, 0, 0, 0, 0, 0, 0, 0]) }
const fakeLlm = (answer: string): Llm => ({
  provider: 'fake',
  model: 'fake-1',
  json: async (args) => args.validate.parse({ answer, confidence: 'high', conflicts: [] }),
})

describe('recall tracing', () => {
  it('records nothing when it is off, which is the default', async () => {
    vi.stubEnv('TRACING', '')
    const g = globalThis as { __aimTrace?: unknown }
    delete g.__aimTrace
    expect((await search(db, { q: 'zebrafish' }, null, null)).hits.length).toBeGreaterThan(0)
    expect(g.__aimTrace).toBeUndefined() // the SDK was not loaded
    expect(await recentTraces()).toEqual({ traces: [], lastExport: null })
  })

  it('does not change search results or how failures are reported', async () => {
    const fail = async () => { throw new Error('zebrafish model failed') }
    const run = async (mode: string) => {
      vi.stubEnv('TRACING', mode)
      return search(db, { q: 'zebrafish database' }, { ...embedder, embed: fail }, { name: 'toy', model: 'toy-reranker', score: fail })
    }
    const off = await run('none')
    const on = await run('local')
    expect(off.hits.length).toBeGreaterThan(0)
    expect(off.semanticError).toBeTruthy()
    expect(off.rerankError).toBeTruthy()
    expect(on).toEqual(off)
  })

  it('shows which messages a search found, with the steps inside it', async () => {
    vi.stubEnv('TRACING', 'local')
    const reranker = { name: 'toy', model: 'toy-reranker', score: async (_q: string, texts: string[]) => texts.map((_, i) => i) }
    const res = await search(db, { q: 'zebrafish database' }, null, reranker)
    const { traces } = await recentTraces()
    expect(traces).toHaveLength(1)
    const [root, ...steps] = traces[0].spans
    expect(root).toMatchObject({ name: 'recall.search', parentId: null })
    expect(steps.map((s) => s.name)).toEqual(['search.keyword', 'search.rerank', 'search.snippets', 'search.titles'])
    expect(steps.every((s) => s.parentId === root.id)).toBe(true)
    expect(root.attributes['recall.hit.message_ids']).toEqual(res.hits.map((h) => h.messageId))
    // The toy re-ranker prefers the last hit, so the first one was second before re-ranking.
    expect(root.attributes['recall.hit.rank_before_rerank']).toEqual([2, 1])
  })

  it('lists steps in the order they started when the clock cannot tell them apart', async () => {
    vi.stubEnv('TRACING', 'local')
    const reranker = { name: 'toy', model: 'toy-reranker', score: async (_q: string, texts: string[]) => texts.map((_, i) => i) }
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    try {
      await search(db, { q: 'zebrafish database' }, null, reranker)
    } finally {
      vi.useRealTimers()
    }
    const { traces } = await recentTraces()
    expect(traces[0].spans.map((s) => s.offsetMs)).toEqual([0, 0, 0, 0, 0])
    expect(traces[0].spans.map((s) => s.name)).toEqual(['recall.search', 'search.keyword', 'search.rerank', 'search.snippets', 'search.titles'])
  })

  it('puts retrieval and citations of one question in one trace', async () => {
    vi.stubEnv('TRACING', 'local')
    const answer = await answerQuestion(db, QUESTION, fakeLlm('PostgreSQL [S1]. Also this [S99].'))
    const { traces } = await recentTraces()
    expect(traces).toHaveLength(1)
    const parentOf = (name: string) => {
      const span = traces[0].spans.find((s) => s.name === name)!
      return traces[0].spans.find((s) => s.id === span.parentId)?.name
    }
    expect(parentOf('recall.retrieve')).toBe('recall.ask')
    expect(parentOf('recall.search')).toBe('recall.retrieve')
    expect(parentOf('search.keyword')).toBe('recall.search')
    expect(traces[0].spans[0].attributes).toMatchObject({ 'recall.mode': 'ai', 'recall.sources.cited': [1], 'recall.citations.removed': 1 })
    const root = traces[0].spans[0].attributes
    expect(root['recall.source.message_ids']).toEqual(answer.sources.map((s) => s.messageId))
    expect(root['recall.source.types']).toHaveLength(answer.sources.length)
  })

  it('adds tokens, and cost only when prices are set and the requested model answered', async () => {
    vi.stubEnv('TRACING', 'local')
    vi.stubEnv('AI_PROVIDER', 'gemini')
    vi.stubEnv('GEMINI_API_KEY', 'test-key')
    vi.stubEnv('AI_MODEL', 'gemini-x')
    let modelVersion = 'gemini-x-001'
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ answer: 'PostgreSQL [S1].', confidence: 'high', conflicts: [] }) }] } }],
        usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 150, thoughtsTokenCount: 50 },
        modelVersion,
      }),
    }))
    const ask = async () => {
      await answerQuestion(db, QUESTION, getLlm(db))
      return (await recentTraces()).traces[0].spans.find((s) => s.name === 'recall.ai_call')!.attributes
    }
    const free = await ask()
    expect(free).toMatchObject({ 'gen_ai.request.model': 'gemini-x', 'gen_ai.usage.input_tokens': 1000, 'gen_ai.usage.output_tokens': 200 })
    expect(free).not.toHaveProperty('recall.cost_usd')
    vi.stubEnv('AI_PRICE_INPUT', '2')
    vi.stubEnv('AI_PRICE_OUTPUT', '10')
    expect((await ask())['recall.cost_usd']).toBeCloseTo(0.004)
    for (modelVersion of ['other-model', 'gemini-x-lite', 'gemini-x-5']) expect(await ask()).not.toHaveProperty('recall.cost_usd')
  })

  it('keeps the error type but not its message, and still throws', async () => {
    vi.stubEnv('TRACING', 'local')
    await expect(recall('recall.test', {}, () => step('inner', {}, async () => { throw new TypeError('quotes zebrafish text') }))).rejects.toThrow('quotes zebrafish text')
    const { traces } = await recentTraces()
    expect(traces[0].error).toBe(true)
    expect(traces[0].spans[1].attributes).toEqual({ 'error.type': 'TypeError' })
    expect(JSON.stringify(traces)).not.toContain('zebrafish')
  })

  it('ignores steps outside a recall, keeps parallel recalls apart and limits how many are kept', async () => {
    vi.stubEnv('TRACING', 'local')
    await step('background', {}, async () => 1)
    expect((await recentTraces()).traces).toEqual([])
    const wait = () => new Promise((r) => setTimeout(r, 1))
    await Promise.all(Array.from({ length: MAX_TRACES + 5 }, (_, i) => recall('r', { i }, async () => { await wait(); await step('s', { i }, wait) })))
    const { traces } = await recentTraces()
    expect(traces).toHaveLength(MAX_TRACES)
    for (const tr of traces) expect(tr.spans.map((s) => s.attributes.i)).toEqual([tr.spans[0].attributes.i, tr.spans[0].attributes.i])
  })

  it('sends traces to an OTLP collector without any question, message or title text', async () => {
    const bodies: string[] = []
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c)).on('end', () => {
        bodies.push(`${req.url} ${Buffer.concat(chunks)}`)
        res.setHeader('content-type', 'application/json').end('{}')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    try {
      vi.stubEnv('TRACING', 'otlp')
      vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
      await search(db, { q: QUESTION }, embedder, null)
      vi.stubEnv('AI_PROVIDER', 'gemini')
      vi.stubEnv('GEMINI_API_KEY', 'test-key')
      vi.stubEnv('DATA_DIR', dir)
      const text = JSON.stringify({ answer: 'PostgreSQL [S1].', confidence: 'high', conflicts: [], overview: 'zebrafish uses PostgreSQL [S1].' })
      vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] }) }))
      await answerQuestion(db, QUESTION, getLlm(db))
      const [doc] = await db.query<{ id: number }>(
        `INSERT INTO documents(title, doc_type, request, formats) VALUES ('zebrafish', 'project_report', $1::jsonb, $2) RETURNING id`,
        [JSON.stringify({ docType: 'project_report', query: 'zebrafish', formats: ['md'] }), ['md']],
      )
      await generateDocument(db, doc.id)
      vi.stubGlobal('fetch', async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'bad zebrafish prompt' } }) }))
      await expect(answerQuestion(db, QUESTION, getLlm(db))).rejects.toThrow('zebrafish')
      await flushTraces()
      const sent = bodies.join('\n')
      expect(sent).toMatch(/^\/v1\/traces /)
      for (const name of ['recall.ask', 'recall.search', 'search.vector', 'recall.ai_call', 'document_overview', 'recall.document', 'error.type', 'recall.hit.message_ids', 'ai-chat-memory']) expect(sent).toContain(name)
      expect(sent).not.toMatch(/zebrafish|postgresql|quokka/i)
      expect((await recentTraces()).lastExport?.ok).toBe(true)
    } finally {
      await new Promise((r) => server.close(r))
    }
  })

  it('sends nothing when the collector address is not a URL', async () => {
    vi.stubEnv('TRACING', 'otlp')
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', 'localhost:4318')
    await search(db, { q: 'zebrafish' }, null, null)
    await flushTraces()
    expect(await recentTraces()).toMatchObject({ traces: [{ name: 'recall.search' }], lastExport: null })
  })

  it('keeps searching when the collector refuses traces, and says the export failed', async () => {
    const server = http.createServer((_req, res) => void res.writeHead(400).end())
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    try {
      vi.stubEnv('TRACING', 'otlp')
      vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
      expect((await search(db, { q: 'zebrafish' }, null, null)).hits.length).toBeGreaterThan(0)
      await flushTraces().catch(() => {})
      expect((await recentTraces()).lastExport?.ok).toBe(false)
    } finally {
      await new Promise((r) => server.close(r))
    }
  })
})
