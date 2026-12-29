import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buffer, text } from 'node:stream/consumers'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import yauzl from 'yauzl'
import yazl from 'yazl'
import ConversationPage from '../src/app/(app)/conversations/[id]/page'
import SearchPage from '../src/app/(app)/search/page'
import { GET as original } from '../src/app/api/conversations/[id]/raw/route'
import { POST as upload } from '../src/app/api/imports/route'
import { AnswerView } from '../src/components/AnswerView'
import type { Llm } from '../src/lib/ai/llm'
import * as client from '../src/lib/db/client'
import { buildDocument } from '../src/lib/documents/build'
import { renderDocx, renderMarkdown, renderPdf } from '../src/lib/documents/render'
import { chatSource } from '../src/lib/format'
import { sha256 } from '../src/lib/hash'
import { findInExport } from '../src/lib/importer/export-reader'
import { importFilesAgain, registerUpload, runImport } from '../src/lib/importer/import'
import { enqueueImport } from '../src/lib/importer/queue'
import { scanFolder } from '../src/lib/importer/watcher'
import { processConversation } from '../src/lib/knowledge/process'
import { answerQuestion, renderSources } from '../src/lib/qa'
import { getConversation } from '../src/lib/queries'
import { search } from '../src/lib/search'
import { setSetting } from '../src/lib/settings'
import { marketingConversation } from './fixtures/build-export'

vi.mock('../src/lib/auth', () => ({ guardApi: async () => null, clientIp: async () => null, requirePageLogin: async () => {} }))
vi.mock('../src/lib/importer/queue', () => ({ enqueueImport: vi.fn() }))

let db: client.Db
let dir: string
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-claude-'))
  vi.stubEnv('DATA_DIR', dir)
  db = await client.openDb({ embeddingDim: 8 })
  vi.spyOn(client, 'getDb').mockResolvedValue(db)
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  await db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

const at = (minute: number) => `2026-05-01T10:0${minute}:00.123456Z`
const question = { uuid: 'q', sender: 'human', created_at: at(0), text: 'What should I pack for the crossing?' }
const reply = { uuid: 'r', sender: 'assistant', created_at: at(1), text: 'Bring a waterproof satchel.' }
const trip = {
  uuid: 'c1', name: 'Trip', summary: '', account: { uuid: 'account' },
  created_at: at(0), updated_at: at(5), chat_messages: [question, reply],
}

async function zip(chats: unknown[], more?: unknown[]) {
  const archive = new yazl.ZipFile()
  archive.addBuffer(Buffer.from(JSON.stringify(chats)), 'export/conversations.json')
  if (more) archive.addBuffer(Buffer.from(JSON.stringify(more)), 'export/conversations-2.json')
  archive.end()
  return buffer(archive.outputStream)
}

const json = (chats: unknown[]) => Buffer.from(JSON.stringify(chats))

async function ingest(data: Buffer, sourceLabel?: string) {
  const tempPath = path.join(dir, 'upload.part')
  fs.writeFileSync(tempPath, data)
  const registration = await registerUpload(db, {
    tempPath, originalFilename: 'chatgpt.zip', sourceLabel,
    sha256: sha256(data), size: data.length, rawDir: path.join(dir, 'raw'),
  })
  const stats = registration.duplicateOf ? null : await runImport(db, registration.batchId)
  return { ...registration, stats }
}

const sources = () => db.query('SELECT kind, label FROM sources ORDER BY kind')
const pageParams = (id: number) => ({ params: Promise.resolve({ id: String(id) }), searchParams: Promise.resolve({}) })

it('imports text blocks, pastes and file-only messages from a ZIP, keeping the original intact', async () => {
  const chat = {
    ...trip,
    chat_messages: [
      {
        ...question, content: [{ type: 'text', text: 'Pack these.' }],
        attachments: [{ file_name: 'notes.txt', file_type: 'txt', file_size: 12, extracted_content: 'Passports and binnacles' }],
      },
      {
        ...reply, content: [
          { type: 'thinking', thinking: 'secretthought' },
          { type: 'text', text: 'First part.' },
          { type: 'tool_use', name: 'web_search', input: { query: 'secretquery' } },
          { type: 'tool_result', content: [{ type: 'text', text: 'secretresult' }] },
          { type: 'text', text: 'Second part.' },
        ],
      },
      { uuid: 'photo', sender: 'human', created_at: at(2), content: null, attachments: null, files: [{ file_name: 'photo.png' }] },
    ],
  }
  const file = await zip([{ uuid: 'empty', chat_messages: [] }, chat])
  const { batchId, stats } = await ingest(file)
  expect(stats).toMatchObject({ format: 'zip', newConversations: 1, failedConversations: 0, nodesInFile: 3, reconciliation: { ok: true } })
  expect(await sources()).toEqual([{ kind: 'claude', label: 'Claude' }])
  const [hit] = (await search(db, { q: 'binnacles' }, null)).hits
  expect(hit).toMatchObject({ sourceKind: 'claude', role: 'user' })
  const chatView = await getConversation(db, hit.conversationId)
  expect(chatView).toMatchObject({
    title: 'Trip', externalId: 'c1', createdAt: '2026-05-01T10:00:00.123Z', messageCount: 3,
    canonical: [
      { role: 'user', text: 'Pack these.\n\nPassports and binnacles', metadata: { attachments: [{ name: 'notes.txt' }] } },
      { role: 'assistant', text: 'First part.\n\nSecond part.' },
      { role: 'user', text: '[photo.png]', isHidden: false },
    ],
  })
  expect((await search(db, { q: 'secretthought secretquery secretresult satchel', includeHidden: true }, null)).hits).toEqual([])
  const [record] = await db.query<{ raw: unknown; stored_path: string }>(
    'SELECT raw, stored_path FROM conversation_versions JOIN import_batches ON import_batches.id = batch_id',
  )
  expect(record.raw).toEqual(chat)
  expect(fs.readFileSync(record.stored_path)).toEqual(file)
  expect(await findInExport(record.stored_path, 'c1')).toEqual(chat)
  expect(await findInExport(record.stored_path, 'missing')).toBeNull()
  expect(await ingest(file)).toMatchObject({ duplicateOf: batchId, stats: null })
  expect(await getConversation(db, hit.conversationId)).toEqual(chatView)
})

it('uploads an old bare JSON export, using array order and the optional account label', async () => {
  const chat = {
    ...trip, name: null, chat_messages: [
      { ...question, created_at: at(2) },
      { ...reply, content: [], parent_message_uuid: null, files: null },
    ],
  }
  const label = 'Office – यात्रा'
  const res = await upload(new Request('http://localhost/api/imports', {
    method: 'POST', headers: { 'x-filename': 'chatgpt.zip', 'x-source-label': encodeURIComponent(label) }, body: JSON.stringify([chat]),
  }))
  expect(res.status).toBe(202)
  const { batchId } = await res.json()
  expect(enqueueImport).toHaveBeenCalledWith(batchId)
  expect(await sources()).toEqual([{ kind: 'claude', label }])
  expect(await runImport(db, batchId)).toMatchObject({ format: 'json', messagesAdded: 2 })
  const [row] = await db.query<{ id: number }>('SELECT id FROM conversations')
  expect(await getConversation(db, row.id)).toMatchObject({
    title: 'Untitled conversation', sourceLabel: label, sourceKind: 'claude',
    canonical: [{ text: question.text }, { parentNodeId: 'q', text: reply.text }],
  })
  const raw = await original(new Request('http://localhost/raw'), pageParams(row.id))
  expect(await raw.json()).toEqual(chat)
})

it('follows the newest leaf and shows an edited first question as an earlier version', async () => {
  const root = '00000000-0000-4000-8000-000000000000'
  const chat = {
    ...trip, chat_messages: [
      { ...question, text: 'Old caravan?', parent_message_uuid: root },
      { ...reply, text: 'Try a camper.', parent_message_uuid: 'q' },
      { ...reply, uuid: 'r3', text: 'Buy a ferry ticket.', created_at: '2026-05-01T10:03:00.123457Z', parent_message_uuid: 'q2' },
      { ...question, uuid: 'q2', text: 'New crossing?', created_at: at(2), parent_message_uuid: 'absent' },
      { ...reply, uuid: 'r2', text: 'Earlier reply.', created_at: at(3), parent_message_uuid: 'q2' },
    ],
  }
  const { stats } = await ingest(json([chat]))
  expect(stats).toMatchObject({ warnings: 0, nodesInFile: 5 })
  const [hit] = (await search(db, { q: 'ferry' }, null)).hits
  expect(await getConversation(db, hit.conversationId)).toMatchObject({
    branchCount: 2,
    canonical: [{ nodeId: 'q2', parentNodeId: null }, { nodeId: 'r3', parentNodeId: 'q2', siblingCount: 2 }],
    offPath: [{ nodeId: 'q' }, { nodeId: 'r' }, { nodeId: 'r2' }],
  })
  expect((await search(db, { q: 'caravan camper' }, null)).hits).toHaveLength(0)
  expect((await search(db, { q: 'caravan camper', includeBranches: true }, null)).hits).toHaveLength(2)
  const html = renderToStaticMarkup(await ConversationPage(pageParams(hit.conversationId)))
  expect(html).toContain('href="https://claude.ai/chat/c1"')
  expect(html).toContain('Open in Claude')
  expect(html).toMatch(/<details.*Earlier version.*Old caravan\?.*<\/details>/s)
  expect(html).toContain('Earlier reply.')
  expect(html).not.toContain('ChatGPT')
  const reordered = { ...chat, updated_at: at(6), chat_messages: chat.chat_messages.toReversed() }
  expect((await ingest(json([reordered]))).stats).toMatchObject({ unchangedConversations: 1, updatedConversations: 0 })
})

it('keeps changes and missing flags within one service even when labels and conversation ids match', async () => {
  const gpt = marketingConversation()
  const shared = { ...trip, uuid: gpt.conversation_id }
  const other = { ...trip, uuid: 'other' }
  const newer = { ...trip, updated_at: at(6), chat_messages: [...trip.chat_messages, { ...question, uuid: 'q2', text: 'Where do I board?' }] }
  await ingest(await zip([gpt]), 'Work')
  await ingest(await zip([trip, shared, other]), 'Work')
  const { stats, batchId } = await ingest(await zip([newer, shared]), 'Work')
  expect(stats).toMatchObject({
    updatedConversations: 1, unchangedConversations: 1, messagesAdded: 1, messagesChanged: 0, missingFromExport: 1,
  })
  expect(await sources()).toEqual([{ kind: 'chatgpt', label: 'Work' }, { kind: 'claude', label: 'Work' }])
  const later = { ...gpt, title: 'Campaign', update_time: Date.parse(at(9)) / 1000 }
  expect((await ingest(await zip([later]), 'Work')).stats).toMatchObject({ updatedConversations: 1, missingFromExport: 0 })
  expect(await db.query(
    `SELECT s.kind, c.external_id, c.version, c.missing_since_batch_id FROM conversations c
       JOIN sources s ON s.id = c.source_id ORDER BY c.id`,
  )).toEqual([
    { kind: 'chatgpt', external_id: gpt.conversation_id, version: 2, missing_since_batch_id: null },
    { kind: 'claude', external_id: 'c1', version: 2, missing_since_batch_id: null },
    { kind: 'claude', external_id: gpt.conversation_id, version: 1, missing_since_batch_id: null },
    { kind: 'claude', external_id: 'other', version: 1, missing_since_batch_id: batchId },
  ])
  expect((await ingest(json([trip]), 'Work')).stats).toMatchObject({ olderVersionsKept: 1, updatedConversations: 0 })
  expect((await search(db, { q: 'board' }, null)).hits).toHaveLength(1)
})

it('refuses mixed conversations, even across ZIP parts, before registering anything', async () => {
  const gpt = marketingConversation()
  const error = /both ChatGPT and Claude/
  await expect(ingest(await zip([gpt], [trip]))).rejects.toThrow(error)
  await expect(ingest(json([{ ...gpt, ...trip }]))).rejects.toThrow(error)
  const res = await upload(new Request('http://localhost/api/imports', {
    method: 'POST', body: JSON.stringify([trip, gpt]),
  }))
  expect(res.status).toBe(400)
  expect((await res.json()).error).toMatch(error)
  expect(enqueueImport).not.toHaveBeenCalled()
  expect(await sources()).toEqual([])
  expect(await db.query('SELECT id FROM import_batches')).toEqual([])
  expect(fs.readdirSync(path.join(dir, 'uploads'))).toEqual([])
  expect(fs.existsSync(path.join(dir, 'upload.part'))).toBe(false)
  expect(fs.existsSync(path.join(dir, 'raw'))).toBe(false)
})

it('refuses a queued batch whose source does not match the stored file', async () => {
  await ingest(await zip([trip]))
  await ingest(await zip([marketingConversation()]))
  const before = await db.query('SELECT * FROM conversations ORDER BY id')
  const [claude, chatgpt] = await importFilesAgain(db)
  await db.query(
    'UPDATE import_batches b SET source_id = (SELECT id FROM sources WHERE id <> b.source_id) WHERE id IN ($1, $2)',
    [claude, chatgpt],
  )
  await expect(runImport(db, claude)).rejects.toThrow(/Claude conversation into a ChatGPT source/)
  await expect(runImport(db, chatgpt)).rejects.toThrow(/ChatGPT conversation into a Claude source/)
  expect(await db.query('SELECT * FROM conversations ORDER BY id')).toEqual(before)
})

it('watches ZIP and JSON files once, leaving originals and unrelated downloads alone', async () => {
  const watch = path.join(dir, 'inbox')
  fs.mkdirSync(watch)
  const file = await zip([trip])
  fs.writeFileSync(path.join(watch, 'history.zip'), file)
  fs.writeFileSync(path.join(watch, 'other.JSON'), json([{ ...trip, uuid: 'other' }]))
  fs.writeFileSync(path.join(watch, 'unrelated.json'), '{"hello":"world"}')
  fs.writeFileSync(path.join(watch, 'unrelated.zip'), await zip([{ id: 'test', mapping: [] }]))
  fs.writeFileSync(path.join(watch, 'mixed.zip'), await zip([trip, marketingConversation()]))
  const queued: number[] = []
  const opts = {
    dir: watch, rawDir: path.join(dir, 'raw'), uploadDir: path.join(dir, 'up'),
    sourceLabel: 'ChatGPT', stableMs: 0, onBatch: (id: number) => queued.push(id),
  }
  const result = await scanFolder(db, opts)
  expect(result.imported).toHaveLength(2)
  expect(result.errors).toMatchObject([{ error: expect.stringContaining('both ChatGPT and Claude') }])
  expect(queued).toHaveLength(2)
  expect(await sources()).toEqual([{ kind: 'claude', label: 'Claude' }])
  for (const id of queued) expect(await runImport(db, id)).toMatchObject({ newConversations: 1, failedConversations: 0 })
  expect(fs.readFileSync(path.join(watch, 'history.zip'))).toEqual(file)
  expect(fs.readdirSync(opts.uploadDir)).toEqual([])
  expect(await scanFolder(db, opts)).toMatchObject({ examined: 0, imported: [], errors: [] })
})

it('stores only the essential text, searches omitted words and re-reads both versions in either mode', async () => {
  await setSetting(db, 'store_mode', 'essential')
  const long = 'Pack fewer clothes. ' + 'Roll the shirts and put them in your bag. '.repeat(10) + 'Bring a hydrobarometer.'
  const photo = { ...question, text: '', files: [{ file_name: 'photo.png' }] }
  const paste = '[' + Array(450).fill('packing').join(' ') + ']'
  const chat = {
    ...trip,
    chat_messages: [
      question, { ...reply, text: long }, { ...photo, uuid: 'p1' }, { ...photo, uuid: 'p2' },
      { ...question, uuid: 'paste', text: '', attachments: [{ file_name: 'list.txt', extracted_content: paste }] },
    ],
  }
  const newer = { ...chat, name: 'Packing', updated_at: at(7) }
  await ingest(await zip([chat]))
  const { stats } = await ingest(json([newer]))
  expect(stats?.text).toMatchObject({ mode: 'essential', full: 3, shortened: 2 })
  const [hit] = (await search(db, { q: 'hydrobarometer' }, null)).hits
  expect(hit).toMatchObject({ role: 'assistant', isShortened: true })
  expect(hit.snippet).not.toContain('hydrobarometer')
  const versions = async () => (await db.query<{ raw: unknown }>('SELECT raw FROM conversation_versions ORDER BY version')).map((r) => r.raw)
  const small = await versions()
  expect(small).toEqual([chat, newer].map((c) => ({ update_time: Date.parse(c.updated_at) / 1000 })))
  const raw = await original(new Request('http://localhost/raw?version=2'), pageParams(hit.conversationId))
  expect(await raw.json()).toEqual(newer)

  for (const mode of ['everything', 'essential']) {
    await setSetting(db, 'store_mode', mode)
    const [first, second] = await importFilesAgain(db)
    expect(await runImport(db, first)).toMatchObject({ olderVersionsKept: 1 })
    expect(await runImport(db, second)).toMatchObject({ storedAgain: 1, reconciliation: { ok: true } })
    expect(await versions()).toEqual(mode === 'everything' ? [chat, newer] : small)
    const view = await getConversation(db, hit.conversationId)
    expect(view?.title).toBe('Packing')
    expect(view?.canonical[1].text).toBe(mode === 'everything' ? long : 'Pack fewer clothes.')
    expect(view?.canonical.slice(2, 4).map((m) => m.text)).toEqual(['[photo.png]', '[photo.png]'])
    expect(view?.canonical[4].text.split(' ')).toHaveLength(mode === 'everything' ? 450 : 400)
  }
})

it('names the assistant in search, local answers and AI prompts independently of the account label', async () => {
  await ingest(json([trip]), 'Office')
  const searchHtml = renderToStaticMarkup(await SearchPage({ searchParams: Promise.resolve({ q: 'satchel' }) }))
  expect(searchHtml).toContain('>Claude</span>')
  const answer = await answerQuestion(db, 'satchel', null)
  expect(answer.answer).toContain('Claude, “Trip”')
  expect(renderToStaticMarkup(AnswerView({ answer }))).toContain('Claude: Bring a waterproof satchel.')
  const llm: Llm = {
    provider: 'test', model: 'test',
    async json({ purpose, system, user }) {
      expect(system + user).not.toMatch(/ChatGPT|Office/)
      if (purpose === 'knowledge_extraction') {
        expect(system).toContain('Claude suggests')
        expect(user).toMatch(/Claude .*\nBring a waterproof satchel/)
        return { summary: 'Packing.', entities: [], items: [] } as never
      }
      expect(user).toContain('MESSAGE by Claude')
      return { answer: 'Bring a satchel [S1].', confidence: 'high', conflicts: [] } as never
    },
  }
  await processConversation(db, answer.sources[0].conversationId, llm)
  expect((await answerQuestion(db, 'satchel', llm)).answer).toBe('Bring a satchel [S1].')
  await ingest(json([marketingConversation()]), 'Office')
  const both = await answerQuestion(db, 'satchel coaching', null)
  expect(renderSources(both.sources)).toContain('MESSAGE by ChatGPT')
  expect(renderSources(both.sources)).toContain('MESSAGE by Claude')
  expect(chatSource().link('old/id')).toBe('https://chatgpt.com/c/old%2Fid')
})

it('links both knowledge items and message citations to the original chats in Markdown, PDF and Word', async () => {
  const decision = { ...question, text: 'Decision: we will use the coastal route for the campaign.' }
  await ingest(json([{ ...trip, chat_messages: [decision, reply] }]), 'Office')
  await ingest(json([marketingConversation()]), 'Office')
  const [hit] = (await search(db, { q: 'coastal' }, null)).hits
  expect(await processConversation(db, hit.conversationId, null)).toMatchObject({ items: 1 })
  const doc = await buildDocument(db, { query: 'campaign', docType: 'project_report', formats: ['md', 'docx', 'pdf'] }, null)
  expect(doc.sources).toEqual(expect.arrayContaining([
    expect.objectContaining({ sourceKind: 'claude', messageId: hit.messageId }),
    expect.objectContaining({ sourceKind: 'chatgpt', externalId: 'conv-mkt' }),
  ]))
  const md = renderMarkdown(doc).toString()
  const pdf = (await renderPdf(doc)).toString('latin1')
  const word = await yauzl.fromBufferPromise(await renderDocx(doc))
  let xml = ''
  for await (const entry of word.eachEntry()) {
    if (entry.fileName.startsWith('word/') && !entry.fileName.endsWith('/')) xml += await text(await word.openReadStreamPromise(entry))
  }
  for (const [name, link] of [['Claude', 'https://claude.ai/chat/c1'], ['ChatGPT', 'https://chatgpt.com/c/conv-mkt']]) {
    expect(md).toContain(`[Open in ${name}](${link})`)
    expect(xml).toContain(`Open in ${name}`)
    expect(xml).toContain(link)
    expect(pdf).toContain(link)
  }
})
