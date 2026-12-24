import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { asThread, countWords, siftChat } from '../src/lib/importer/sift'

interface Example { role: string; text: string; how: string; kept: string; keywords: string[] }

/** A copy of tests/data/sift.json of threadrecall, written there by web/tests/parity.mjs. */
const chats: Example[][] = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'sift.json'), 'utf8'))

describe('the rule for what is worth storing', () => {
  // How rare a word is depends on all chats together.
  const seenIn = new Map<string, number>()
  for (const chat of chats) for (const m of chat) countWords(seenIn, m.text)

  it('has examples of every kind', () => {
    const how = new Set(chats.flat().map((m) => m.how))
    expect([...how].sort()).toEqual(['full', 'short', 'skip'])
    expect(chats.flat().length).toBeGreaterThan(80)
  })

  it.each(chats.map((chat, i) => ({ chat, i })))('answers chat $i like the JavaScript and Python versions', ({ chat }) => {
    const mine = siftChat(asThread(chat.map(({ role, text }) => ({ role, text }))), seenIn)
    expect(mine.map(({ how, kept, keywords }) => ({ how, kept, keywords }))).toEqual(
      chat.map(({ how, kept, keywords }) => ({ how, kept, keywords })),
    )
  })
})
