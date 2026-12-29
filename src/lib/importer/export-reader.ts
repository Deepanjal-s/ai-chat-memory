import fs from 'node:fs'
import type { Readable } from 'node:stream'
import yauzl from 'yauzl'
import chain from 'stream-chain'
import { parser } from 'stream-json'
import { streamArray } from 'stream-json/streamers/stream-array.js'
import type { SourceKind } from '../format'
import { isClaude, type ClaudeConversation } from './claude'
import type { RawConversation } from './normalize'

export type ExportConversation = RawConversation | ClaudeConversation

export interface ExportEntry {
  /** File inside the export that the conversation came from. */
  file: string
  /** Position within that file (0-based). */
  index: number
  raw: ExportConversation
}

export interface ExportInventory {
  format: 'zip' | 'json'
  conversationFiles: string[]
  otherFiles: number
}

const CONVERSATION_FILE = /(^|\/)conversations(-\d+)?\.json$/i

export class ExportFormatError extends Error {}
class NotConversationArray extends ExportFormatError {}

export function conversationId(raw: ExportConversation) {
  return isClaude(raw) ? raw.uuid : raw?.conversation_id ?? raw?.id
}

export function hasMapping(raw: ExportConversation) {
  const mapping = raw && typeof raw === 'object' && 'mapping' in raw ? raw.mapping : null
  return !!mapping && typeof mapping === 'object' && !Array.isArray(mapping)
}

/** Check every part before assigning a source. A mixed batch could mark unrelated chats missing. */
export async function detectExportKind(filePath: string): Promise<SourceKind> {
  const kinds = new Set<SourceKind>()
  try {
    for await (const { raw } of await readExport(filePath)) {
      if (isClaude(raw)) kinds.add('claude')
      if (hasMapping(raw)) kinds.add('chatgpt')
      if (kinds.size > 1) {
        throw new ExportFormatError('This export contains both ChatGPT and Claude conversations. Import each service in a separate file.')
      }
    }
  } catch (e) {
    // Keep reporting non-array uploads as failed batches, as before. They cannot contain any chats.
    if (e instanceof NotConversationArray && !kinds.size) return 'chatgpt'
    throw e
  }
  const [kind] = kinds
  if (!kind) throw new ExportFormatError('No ChatGPT or Claude conversations found in this export.')
  return kind
}

export async function detectFormat(filePath: string): Promise<'zip' | 'json'> {
  const fd = await fs.promises.open(filePath, 'r')
  try {
    const buf = Buffer.alloc(4)
    await fd.read(buf, 0, 4, 0)
    return buf[0] === 0x50 && buf[1] === 0x4b ? 'zip' : 'json'
  } finally {
    await fd.close()
  }
}

/** Stream one conversation at a time so the export can be larger than memory. */
export async function readExport(
  filePath: string,
  onInventory?: (inv: ExportInventory) => void,
): Promise<AsyncGenerator<ExportEntry>> {
  const format = await detectFormat(filePath)
  if (format === 'json') {
    onInventory?.({ format, conversationFiles: ['conversations.json'], otherFiles: 0 })
    return streamConversations(fs.createReadStream(filePath), 'conversations.json')
  }
  const zip = await openZip(filePath)
  const entries = await listEntries(zip)
  const convFiles = entries.filter((e) => CONVERSATION_FILE.test(e.fileName)).sort((a, b) => a.fileName.localeCompare(b.fileName))
  if (convFiles.length === 0) {
    zip.close()
    throw new ExportFormatError('No conversations.json found in this ZIP. Is it a ChatGPT or Claude data export?')
  }
  onInventory?.({
    format,
    conversationFiles: convFiles.map((e) => e.fileName),
    otherFiles: entries.filter((e) => !e.fileName.endsWith('/')).length - convFiles.length,
  })
  return (async function* () {
    try {
      for (const entry of convFiles) {
        const stream = await openEntry(zip, entry)
        yield* streamConversations(stream, entry.fileName)
      }
    } finally {
      zip.close()
    }
  })()
}

/** The original JSON of one conversation, or null when it is not in this export. As in an import, a later copy counts. */
export async function findInExport(filePath: string, externalId: string): Promise<ExportConversation | null> {
  let found: ExportConversation | null = null
  for await (const { raw } of await readExport(filePath)) if (conversationId(raw) === externalId) found = raw
  return found
}

/** Avoid copying unrelated downloads. Registration checks the entire copy before importing it. */
export async function looksLikeExport(filePath: string): Promise<boolean> {
  try {
    for await (const { raw } of await readExport(filePath)) {
      if (conversationId(raw) && (isClaude(raw) || hasMapping(raw))) return true
    }
  } catch (e) {
    if (!(e instanceof ExportFormatError)) throw e
  }
  return false
}

async function* streamConversations(input: Readable, file: string): AsyncGenerator<ExportEntry> {
  const pipeline = chain([input, parser(), streamArray()])
  try {
    for await (const item of pipeline as AsyncIterable<{ key: number; value: ExportConversation }>) {
      yield { file, index: item.key, raw: item.value }
    }
  } catch (e) {
    const msg = (e as Error).message
    if (/top-level object should be an array/i.test(msg)) {
      throw new NotConversationArray(`${file} is not a JSON array of conversations (${msg})`)
    }
    throw new ExportFormatError(`Could not parse ${file}: ${msg}`)
  } finally {
    input.destroy()
  }
}

function openZip(filePath: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) =>
    yauzl.open(filePath, { lazyEntries: true, autoClose: false }, (err, zip) => (err ? reject(err) : resolve(zip!))),
  )
}

function listEntries(zip: yauzl.ZipFile): Promise<yauzl.Entry[]> {
  return new Promise((resolve, reject) => {
    const out: yauzl.Entry[] = []
    zip.on('entry', (e: yauzl.Entry) => {
      out.push(e)
      zip.readEntry()
    })
    zip.once('end', () => resolve(out))
    zip.once('error', reject)
    zip.readEntry()
  })
}

function openEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Readable> {
  return new Promise((resolve, reject) =>
    zip.openReadStream(entry, (err, stream) => (err ? reject(err) : resolve(stream!))),
  )
}
