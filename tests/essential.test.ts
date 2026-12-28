/** Storing only the essential text: import, search, sources and captures, and changing the choice in both directions. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import yazl from 'yazl'
import { ingestCapture, type CapturePayload } from '../src/lib/capture/ingest'
import { openDb, type Db } from '../src/lib/db/client'
import { sha256 } from '../src/lib/hash'
import { findInExport } from '../src/lib/importer/export-reader'
import { importFilesAgain, registerUpload, runImport } from '../src/lib/importer/import'
import { answerQuestion, renderSources } from '../src/lib/qa'
import { search } from '../src/lib/search'
import { setSetting, type StoreMode } from '../src/lib/settings'
import { conversation, t, vk7Conversation } from './fixtures/build-export'

let db: Db
let dir: string
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-essential-'))
  db = await openDb({ embeddingDim: 8 })
})
afterEach(async () => {
  await db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

const choose = (mode: StoreMode, into = db) => setSetting(into, 'store_mode', mode)
const n = async (sql: string, params: unknown[] = []) => (await db.query<{ n: number }>(`SELECT (${sql})::int AS n`, params))[0].n

async function importConvs(convs: unknown[], into = db) {
  const file = path.join(dir, `up-${Math.random()}`)
  const zip = new yazl.ZipFile()
  zip.addBuffer(Buffer.from(JSON.stringify(convs)), 'conversations.json', { mtime: new Date(0) })
  zip.end()
  await new Promise<void>((res, rej) => zip.outputStream.pipe(fs.createWriteStream(file)).on('close', res).on('error', rej))
  const buf = fs.readFileSync(file)
  const args = { tempPath: file, originalFilename: 'e.zip', sha256: sha256(buf), size: buf.length, sourceLabel: 'ChatGPT', rawDir: path.join(dir, 'raw') }
  const { batchId, duplicateOf } = await registerUpload(into, args)
  return { batchId, duplicateOf, stats: duplicateOf ? null : await runImport(into, batchId) }
}

async function readAgain() {
  const stats = []
  for (const id of await importFilesAgain(db)) stats.push(await runImport(db, id))
  return stats
}

const QUESTION =
  'Can you explain in detail how a sourdough starter works, which flour is best for it, how warm the kitchen has to be, how often it needs ' +
  'food, which jar is the right one, why people talk about the float test, and what to do when it smells like acetone after three days in ' +
  'the fridge? Please also compare rye, spelt and wheat, and say which of the three is the easiest for a beginner without a kitchen scale.'
const REPLY =
  'A sourdough starter is a mix of flour and water with wild yeast. It needs regular feeding.\n\n' +
  '1. **Feeding** - give it the same amount of flour and water every day, best in the morning before breakfast\n' +
  '2. **Temperature** - keep it near 25 degrees, for example on top of the refrigerator or close to a radiator\n' +
  '3. **Smell** - acetone means that it is hungry, so feed it twice a day until the smell of pineapple comes back\n\n' +
  '```python\nimport math\nprint("hydration calculator")\n```\n\nA lievito madre is a stiffer Italian relative of this starter, popular for panettone.'
const ABOUT_ME = 'My sister Priya is allergic to walnuts, so I never bake with them.'
const LONG = Array.from({ length: 450 }, (_, i) => `note${i}`).join(' ')

type Msg = Parameters<typeof conversation>[0]['messages'][number]
const baking = (extra: Msg[] = [], current = 'u5', update = '2026-03-01T11:00:00Z') =>
  conversation({
    id: 'conv-bread',
    title: 'Baking bread',
    create: t('2026-03-01T10:00:00Z'),
    update: t(update),
    current,
    messages: [
      { id: 'root', parent: null },
      { id: 'u1', parent: 'root', role: 'user', text: 'Hi!', time: t('2026-03-01T10:00:00Z') },
      { id: 'a1', parent: 'u1', role: 'assistant', text: 'Hello! How can I help you today?', time: t('2026-03-01T10:00:05Z') },
      { id: 'u2', parent: 'a1', role: 'user', text: QUESTION, time: t('2026-03-01T10:01:00Z') },
      { id: 'a2', parent: 'u2', role: 'assistant', text: REPLY, time: t('2026-03-01T10:01:30Z') },
      { id: 'a2x', parent: 'u2', role: 'assistant', text: 'Regenerated: mix flour with water and wait.', time: t('2026-03-01T10:02:00Z') },
      { id: 'u3', parent: 'a2', role: 'user', text: ABOUT_ME, time: t('2026-03-01T10:03:00Z') },
      { id: 'u4', parent: 'u3', role: 'user', text: '[Image]', time: t('2026-03-01T10:04:00Z') },
      { id: 'u4b', parent: 'u4', role: 'user', text: '[Image]', time: t('2026-03-01T10:05:00Z') },
      { id: 'a4', parent: 'u4b', role: 'assistant', text: 'These are fine for her. Is she allergic to sesame too?', time: t('2026-03-01T10:05:10Z') },
      { id: 'u4c', parent: 'a4', role: 'user', text: 'No', time: t('2026-03-01T10:05:30Z') },
      { id: 'u5', parent: 'u4c', role: 'user', text: QUESTION, time: t('2026-03-01T10:06:00Z') },
      ...extra,
    ],
  })

const rows = async (chat = '%') => {
  const all = await db.query<{ node: string; text: string; why: string | null; words: string; bytes: number | null }>(
    `SELECT node_external_id AS node, content_text AS text, stored_why AS why, search_words AS words, full_bytes AS bytes
       FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.external_id LIKE $1 ORDER BY m.id`,
    [chat],
  )
  return Object.fromEntries(all.map(({ node, ...r }) => [node, r]))
}

/** Everything that a reader or a search can see of the archive. */
const archive = async (of = db) => ({
  messages: await of.query(
    `SELECT node_external_id, content_text, stored_why, full_bytes, text_hash, search_words, m.tsv::text, is_canonical, canonical_position,
            present_in_latest FROM messages m JOIN conversations c ON c.id = m.conversation_id ORDER BY c.external_id, node_external_id`,
  ),
  versions: await of.query('SELECT v.version, v.content_hash, raw FROM conversation_versions v JOIN conversations c ON c.id = conversation_id ORDER BY external_id, v.version'),
  chunks: await of.query('SELECT ordinal, text FROM chunks JOIN conversations c ON c.id = conversation_id ORDER BY external_id, ordinal'),
})

describe('importing only the essential text', () => {
  beforeEach(() => choose('essential'))

  it('keeps every message, but only a part of the long ones and nothing of small talk', async () => {
    const { stats } = await importConvs([baking([{ id: 'u6', parent: 'u5', role: 'user', text: LONG }], 'u6')])
    expect(stats!.reconciliation).toMatchObject({ ok: true, expectedNodes: 13, storedNodes: 13 })
    const r = await rows()
    expect(r.u1).toMatchObject({ text: '', why: 'small' })
    expect(r.a1).toMatchObject({ text: '', why: 'small' })
    expect(r.u2).toMatchObject({ text: QUESTION, why: null, words: '', bytes: null })
    expect(r.u6).toMatchObject({ why: 'mine', bytes: LONG.length })
    expect(r.u6.text).toBe(`${LONG.slice(0, LONG.indexOf(' note400'))}…`)
    expect(r.a2).toMatchObject({ why: 'gist', bytes: REPLY.length })
    expect(r.a2.text).toMatch(/^A sourdough starter is a mix of flour and water with wild yeast\.\nFeeding - give it/)
    expect(r.a2.text).not.toContain('hydration')
    expect(r.a2.words.split(' ')).toEqual(expect.arrayContaining(['refrigerator', 'pineapple', 'panettone']))
    expect(r.a2x).toMatchObject({ text: 'Regenerated: mix flour with water and wait.', why: null, words: '', bytes: null })
    expect(r.u3).toMatchObject({ text: ABOUT_ME, why: null })
    // Two pictures are not the same message sent twice; the same question is.
    expect(r.u4b).toMatchObject({ text: '[Image]', why: null })
    expect(r.u5).toMatchObject({ text: '', why: 'again' })
    // "No" alone says nothing, so its question is stored with it. Nothing of the message is missing: it counts as full.
    expect(r.u4c).toMatchObject({ text: '(Is she allergic to sesame too?) No', why: 'answer', bytes: 2 })
    expect(stats!.text).toMatchObject({ mode: 'essential', full: 7, shortened: 2, skipped: 3 })
    expect(stats!.text!.storedBytes).toBeLessThan(stats!.text!.bytes)
  })

  it('leaves the original out of the database and reads it from the export file', async () => {
    await importConvs([baking(), vk7Conversation()])
    const [v] = await db.query<{ raw: unknown; stored_path: string }>(
      'SELECT v.raw, b.stored_path FROM conversation_versions v JOIN import_batches b ON b.id = v.batch_id ORDER BY v.id LIMIT 1',
    )
    expect(v.raw).toEqual({ update_time: t('2026-03-01T11:00:00Z') })
    expect(await findInExport(v.stored_path, 'conv-bread')).toEqual(JSON.parse(JSON.stringify(baking())))
    expect(await findInExport(v.stored_path, 'unknown')).toBeNull()
  })

  it('finds rare words that are left out, but never shows them or gives them to an AI', async () => {
    await importConvs([baking()])
    const { hits } = await search(db, { q: 'panettone' }, null)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ isShortened: true, role: 'assistant' })
    expect(hits[0].snippet).toMatch(/^A sourdough starter/)
    expect((await search(db, { q: 'wild yeast' }, null)).hits[0].snippet).toContain('\u0001')

    const { sources } = await answerQuestion(db, 'What is panettone?', null)
    const prompt = renderSources(sources)
    expect(prompt).toContain('A sourdough starter is a mix')
    expect(prompt).toContain('[…message continues]')
    const [answer] = (await search(db, { q: 'sesame allergic', role: 'user' }, null)).hits
    expect(answer).toMatchObject({ isShortened: false })
    expect(answer.snippet.replace(/[\u0001\u0002]/g, '')).toBe('(Is she allergic to sesame too?) No')
    const chunks = (await db.query<{ text: string }>('SELECT text FROM chunks')).map((c) => c.text).join('\n')
    for (const place of [prompt, chunks]) expect(place).not.toMatch(/panettone|pineapple|refrigerator|calculator/)
  })

  it('does not match rare words as a phrase that nobody wrote', async () => {
    await importConvs([baking()])
    const [first, second] = (await rows()).a2.words.split(' ')
    expect((await search(db, { q: `${first} ${second}` }, null)).hits).toHaveLength(1)
    expect((await search(db, { q: `"${first} ${second}"` }, null)).hits).toHaveLength(0)
  })

  it('takes over an edited chat from a newer export', async () => {
    await importConvs([baking(), vk7Conversation()])
    // The question is asked on a new first branch now. There it is the first one, so there it is stored.
    const edited = baking([{ id: 'u1e', parent: 'root', role: 'user', text: QUESTION }], 'u1e', '2026-03-09T00:00:00Z')
    const { stats } = await importConvs([edited, vk7Conversation()])
    expect(stats).toMatchObject({ updatedConversations: 1, unchangedConversations: 1, messagesAdded: 1, messagesChanged: 0, reconciliation: { ok: true } })
    const r = await rows('conv-bread')
    expect(r.u1e).toMatchObject({ text: QUESTION, why: null })
    expect(r.u2).toMatchObject({ why: 'again', text: '' })
    expect((await search(db, { q: 'sourdough acetone fridge' }, null)).hits).toHaveLength(1)
  })

  it('does not lose newer messages to an older export', async () => {
    const newer = baking([{ id: 'u6', parent: 'u5', role: 'user', text: 'I moved to Kochi last week.' }], 'u6', '2026-03-09T00:00:00Z')
    await importConvs([newer])
    const before = await archive()
    const { stats } = await importConvs([baking()])
    expect(stats).toMatchObject({ olderVersionsKept: 1, updatedConversations: 0, reconciliation: { ok: true } })
    expect((await archive()).messages).toEqual(before.messages)
    expect(before.versions).toHaveLength(1)
    expect((await archive()).versions).toHaveLength(2)
  })

  it('keeps a reply apart from the turn above, when the message between them has no stored text', async () => {
    await importConvs([
      conversation({
        id: 'conv-photo',
        title: 'Cat',
        create: 1,
        update: 2,
        current: 'a2',
        messages: [
          { id: 'r', parent: null },
          { id: 'u1', parent: 'r', role: 'user', text: 'Is my cat Miso too heavy with five kilos?' },
          { id: 'a1', parent: 'u1', role: 'assistant', text: 'Five kilos can be fine for a big cat.' },
          { id: 'u2', parent: 'a1', role: 'user', text: 'Is my cat Miso too heavy with five kilos?' },
          { id: 'a2', parent: 'u2', role: 'assistant', text: 'It depends on the breed.' },
        ],
      }),
    ])
    const chunks = await db.query<{ text: string }>('SELECT text FROM chunks ORDER BY ordinal')
    expect(chunks.map((c) => c.text)).toEqual([
      'User: Is my cat Miso too heavy with five kilos?\n\nAssistant: Five kilos can be fine for a big cat.',
      'Assistant: It depends on the breed.',
    ])
  })
})

describe('changing the choice', () => {
  it('leaves unchanged conversations alone in every normal import', async () => {
    await importConvs([baking(), vk7Conversation()])
    const before = await archive()
    expect(before.messages.every((m) => m.stored_why === null)).toBe(true)
    await choose('essential')
    // The same file again is a duplicate, and in a newer export only the changed conversation follows the choice.
    expect((await importConvs([baking(), vk7Conversation()])).duplicateOf).not.toBeNull()
    expect(await archive()).toEqual(before)
    const renamed = vk7Conversation([{ id: 'u9', parent: 'a2b', role: 'user', text: 'thanks' }], 'u9')
    renamed.update_time = t('2026-03-09T00:00:00Z')
    const { stats } = await importConvs([baking(), renamed])
    expect(stats).toMatchObject({ updatedConversations: 1, unchangedConversations: 1, storedAgain: 0 })
    expect((await rows('conv-bread')).a2).toMatchObject({ text: REPLY, why: null })
    expect((await rows('conv-vk7')).u9).toMatchObject({ text: '', why: 'small' })
    expect(await db.query('SELECT external_id, store_mode FROM conversations ORDER BY 1')).toEqual([
      { external_id: 'conv-bread', store_mode: 'everything' },
      { external_id: 'conv-vk7', store_mode: 'essential' },
    ])
  })

  it('stores all conversations the other way when asked, and back, exactly like a first import', async () => {
    const other = await openDb({ embeddingDim: 8 })
    try {
      await choose('essential', other)
      await importConvs([baking(), vk7Conversation()], other)
      await importConvs([baking(), vk7Conversation()])
      const everything = await archive()
      await choose('essential')
      expect(await readAgain()).toMatchObject([
        { newConversations: 0, updatedConversations: 0, unchangedConversations: 2, storedAgain: 2, reconciliation: { ok: true } },
      ])
      expect(await archive()).toEqual(await archive(other))
      expect(await readAgain()).toMatchObject([{ unchangedConversations: 2, storedAgain: 0 }])
      await choose('everything')
      expect(await readAgain()).toMatchObject([{ storedAgain: 2 }])
      expect(await archive()).toEqual(everything)
    } finally {
      await other.close()
    }
  })

  it('reads several exports again in their order: old copies, missing chats and the history stay right', async () => {
    const longer = baking([{ id: 'u6', parent: 'u5', role: 'user', text: 'I moved to Kochi last week.' }], 'u6', '2026-06-09T00:00:00Z')
    await importConvs([baking(), vk7Conversation()])
    await importConvs([longer]) // VK7 was deleted in ChatGPT
    const history = 'SELECT id, status, stats FROM import_batches WHERE id <= 2 ORDER BY id'
    const before = { history: await db.query(history), archive: await archive() }
    await choose('essential')
    const stats = await readAgain()
    expect(stats).toMatchObject([{ olderVersionsKept: 1, storedAgain: 1 }, { storedAgain: 1, missingFromExport: 1 }])
    expect(stats.every((s) => s.reconciliation!.ok)).toBe(true)
    expect(await db.query(history)).toEqual(before.history)
    expect(await n('SELECT count(*) FROM conversations WHERE missing_since_batch_id IS NOT NULL')).toBe(1)
    expect((await archive()).versions.every((v) => !('mapping' in (v.raw as object)))).toBe(true)
    expect((await rows()).u6).toMatchObject({ text: 'I moved to Kochi last week.' })
    await choose('everything')
    await readAgain()
    expect(await archive()).toEqual(before.archive)
  })
})

describe('live capture of only the essential text', () => {
  const live = (messages: CapturePayload['messages'], at = '2026-07-01T10:00:00Z'): CapturePayload => ({
    conversationId: 'live-aaaaaaaa',
    title: 'Baking bread',
    url: 'https://chatgpt.com/c/live-aaaaaaaa',
    capturedAt: at,
    extensionVersion: '1',
    messages,
  })
  const first: CapturePayload['messages'] = [
    { id: 'm1', role: 'user', text: QUESTION },
    { id: null, role: 'assistant', text: REPLY },
  ]

  beforeEach(() => choose('essential'))

  it('stores new messages shortened, recognises them again, and keeps no text in the capture log', async () => {
    expect(await ingestCapture(db, live(first))).toMatchObject({ created: true, added: 2 })
    // The reply has no id: it is recognised by its text, of which only a part is stored.
    expect(await ingestCapture(db, live([...first, { id: 'm3', role: 'user', text: ABOUT_ME }]))).toMatchObject({ added: 1, updated: 0, unchanged: 2 })
    expect(await db.query('SELECT role, stored_why FROM messages ORDER BY canonical_position')).toEqual([
      { role: 'user', stored_why: null },
      { role: 'assistant', stored_why: 'gist' },
      { role: 'user', stored_why: null },
    ])
    expect((await search(db, { q: 'panettone' }, null)).hits).toHaveLength(1)
    const log = JSON.stringify(await db.query('SELECT raw FROM capture_events'))
    expect(log).toContain('"m1"')
    expect(log).not.toMatch(/sourdough|Priya/)
  })

  it('stores the longer text of a reply that was not finished', async () => {
    await ingestCapture(db, live([first[0], { id: 'm2', role: 'assistant', text: 'A sourdough starter is' }]))
    expect(await ingestCapture(db, live([first[0], { id: 'm2', role: 'assistant', text: REPLY }]))).toMatchObject({ updated: 1, unchanged: 1 })
    expect(await n("SELECT count(*) FROM messages WHERE stored_why = 'gist'")).toBe(1)
  })

  it('stores everything again when the chat is seen after changing back', async () => {
    await ingestCapture(db, live(first))
    await choose('everything')
    expect(await ingestCapture(db, live(first))).toMatchObject({ added: 0, updated: 1, unchanged: 1 })
    expect(await db.query('SELECT content_text, stored_why, search_words FROM messages ORDER BY canonical_position')).toEqual([
      { content_text: QUESTION, stored_why: null, search_words: '' },
      { content_text: REPLY, stored_why: null, search_words: '' },
    ])
    expect(await ingestCapture(db, live(first))).toMatchObject({ updated: 0, unchanged: 2 })
  })

  it('stores an answer with its question, and recognises it when it is seen again', async () => {
    const asked: CapturePayload['messages'] = [
      { id: null, role: 'assistant', text: 'Is she allergic to sesame too?' },
      { id: null, role: 'user', text: 'No' },
    ]
    await ingestCapture(db, live([...first, ...asked]))
    expect((await search(db, { q: 'sesame', role: 'user' }, null)).hits).toHaveLength(1)
    expect(await ingestCapture(db, live([...first, ...asked]))).toMatchObject({ added: 0, updated: 0, unchanged: 4 })
    await choose('everything')
    await ingestCapture(db, live([...first, ...asked]))
    expect(await db.query("SELECT content_text, stored_why FROM messages WHERE role = 'user' ORDER BY id DESC LIMIT 1")).toEqual([
      { content_text: 'No', stored_why: null },
    ])
  })

  it('does not judge a reply to a photo as a reply to the small talk above it', async () => {
    await ingestCapture(
      db,
      live([
        { id: 'm1', role: 'user', text: 'ok' },
        { id: 'm2', role: 'user', text: '' },
        { id: 'm3', role: 'assistant', text: 'This is a Maine Coon.' },
      ]),
    )
    expect((await rows()).m3).toMatchObject({ text: 'This is a Maine Coon.', why: null })
  })

  it('a later export takes over, also for messages that were captured without an id', async () => {
    await ingestCapture(db, live(first))
    const exported = conversation({
      id: 'live-aaaaaaaa',
      title: 'Baking bread',
      create: t('2026-07-01T10:00:00Z'),
      update: t('2026-07-01T12:00:00Z'),
      current: 'x2',
      messages: [
        { id: 'r', parent: null },
        { id: 'm1', parent: 'r', role: 'user', text: QUESTION },
        { id: 'x2', parent: 'm1', role: 'assistant', text: REPLY },
      ],
    })
    expect((await importConvs([exported])).stats).toMatchObject({ updatedConversations: 1, reconciliation: { ok: true } })
    const shown = await db.query('SELECT node_external_id, stored_why FROM messages WHERE is_canonical AND NOT is_hidden ORDER BY canonical_position')
    expect(shown).toEqual([{ node_external_id: 'm1', stored_why: null }, { node_external_id: 'x2', stored_why: 'gist' }])
    // Seen again without an id after the export: it is the exported reply, not a new message.
    expect(await ingestCapture(db, live(first, '2026-07-02T10:00:00Z'))).toMatchObject({ added: 0, updated: 0, unchanged: 2 })
  })
})
