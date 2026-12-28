/**
 * The check of retrieval.test.ts for people who store only the essential text: the same 36 questions, import and search.
 * A shortened message counts only when the known answer is still in what is stored of it.
 * A file of its own, because every question opens a database and one test process should not open all 72.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { expect, it } from 'vitest'
import { packBudget, rankMessages, type BenchConversation, type RankedMessage } from '../src/lib/bench'

interface FixtureConversation extends BenchConversation { evidence_groups: string[][] }

const BUDGET = 4000
// Measured 2026-12-28: any-evidence 31/36, all-evidence 31/36 (everything stored: 32/36 and 28/36). Floors sit one question below.
const FLOOR = { any: 30, all: 30 }

const file = (name: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', name))
const answers: Record<string, string> = JSON.parse(file('longmemeval-mini-answers.json').toString('utf8'))
const fixture: FixtureConversation[] = zlib
  .gunzipSync(file('longmemeval-mini.jsonl.gz'))
  .toString('utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l))

const FILL = new Set(
  (
    'a an the of to in on at for and or but is are was were be been i my me you your it its that this with as by from do does did have has ' +
    'had what which who when where how why can could would will about there their they we our he she his her not no so if any some'
  ).split(' '),
)
const wordsOf = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [])

/** At least 80% of the words of the answer that the original message had are in the stored text (the measure of threadrecall). */
function answerStays(original: string, stored: string, answer: string): boolean {
  if (stored === original) return true
  const [had, has] = [wordsOf(original), wordsOf(stored)]
  const needed = [...wordsOf(answer)].filter((w) => !FILL.has(w) && had.has(w))
  if (!needed.length) return stored.length >= 0.9 * original.length
  return needed.filter((w) => has.has(w)).length >= 0.8 * needed.length
}

function score(conv: FixtureConversation, ranked: RankedMessage[]) {
  const original = new Map(conv.sessions.flatMap((s) => s.messages.map((m) => [m.id, m.content] as const)))
  const taken = packBudget(ranked.map((m) => m.id), new Map(ranked.map((m) => [m.id, m.text.length])), BUDGET)
  const good = new Set(ranked.filter((m) => taken.has(m.id) && answerStays(original.get(m.id)!, m.text, answers[conv.id])).map((m) => m.id))
  const hit = conv.evidence_groups.map((g) => g.some((id) => good.has(id)))
  return { any: hit.some(Boolean), all: hit.every(Boolean) }
}

it(
  `keeps evidence recall at ${BUDGET} tokens above the recorded floor when only the essential text is stored`,
  async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-retrieval-essential-'))
    try {
      const scores = []
      for (const conv of fixture) scores.push(score(conv, await rankMessages(conv, workDir, null, null, 30, 'essential')))
      const [any, all] = [scores.filter((s) => s.any).length, scores.filter((s) => s.all).length]
      console.log(`essential text: any-evidence ${any}/${fixture.length}, all-evidence ${all}/${fixture.length}`)
      expect(any).toBeGreaterThanOrEqual(FLOOR.any)
      expect(all).toBeGreaterThanOrEqual(FLOOR.all)
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true })
    }
  },
  600_000,
)
