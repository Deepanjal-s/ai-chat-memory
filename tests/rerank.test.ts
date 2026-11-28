import { afterEach, describe, expect, it, vi } from 'vitest'
import { config } from '../src/lib/config'
import { asksAssistant, capQuery, MAX_QUERY_CHARS, rerankIds, userTurnBoost, type Reranker } from '../src/lib/rerank'
import { benchSettings, resumeMismatch } from '../src/lib/bench'

const texts = async (ids: number[]) => new Map(ids.map((id) => [id, `doc ${id}`]))
const byScore = (s: Record<number, number>): Reranker => ({
  name: 'toy',
  model: 'toy',
  score: async (_q, docs) => docs.map((d) => s[Number(d.split(' ')[1])] ?? 0),
})

describe('rerankIds', () => {
  it('re-orders only the top N and keeps the tail in place', async () => {
    expect(await rerankIds(byScore({ 3: 5, 2: 1 }), 'q', [1, 2, 3, 4, 5], texts, 3)).toEqual([3, 2, 1, 4, 5])
  })

  it('keeps the original order on ties', async () => {
    expect(await rerankIds(byScore({}), 'q', [4, 2, 9], texts, 10)).toEqual([4, 2, 9])
  })

  it('does nothing for fewer than two candidates', async () => {
    let called = false
    const r: Reranker = { name: 'x', model: 'x', score: async () => ((called = true), []) }
    expect(await rerankIds(r, 'q', [7], texts, 5)).toEqual([7])
    expect(called).toBe(false)
  })
})

describe('user-turn boost', () => {
  it('lifts a user message over a slightly better assistant message', async () => {
    const role: Record<number, string> = { 1: 'assistant', 2: 'user' }
    const boost = (id: number) => userTurnBoost('where did I study?', role[id], 3)
    expect(await rerankIds(byScore({ 1: 2, 2: 0 }), 'q', [1, 2], texts, 10)).toEqual([1, 2])
    expect(await rerankIds(byScore({ 1: 2, 2: 0 }), 'q', [1, 2], texts, 10, boost)).toEqual([2, 1])
  })

  it('is off for questions about what the assistant said, for assistant turns, and at 0', () => {
    expect(userTurnBoost('what did you recommend for dinner?', 'user', 3)).toBe(0)
    expect(userTurnBoost('where did I study?', 'assistant', 3)).toBe(0)
    expect(userTurnBoost('where did I study?', 'user', 0)).toBe(0)
    expect(userTurnBoost('where did I study?', 'user', 3)).toBe(3)
  })
})

describe('re-ranker settings', () => {
  it('falls back to 30 candidates for a value that is not a number, and keeps at least 2', async () => {
    const { parseTopN } = await import('../src/lib/config')
    expect(parseTopN('oops')).toBe(30)
    expect(parseTopN('')).toBe(30)
    expect(parseTopN('1')).toBe(30)
    expect(parseTopN('50')).toBe(50)
    expect(parseTopN('12.7')).toBe(12)
  })

  it('turns the user boost off for negative, infinite or invalid values', async () => {
    const { parseBoost } = await import('../src/lib/config')
    expect(parseBoost('3')).toBe(3)
    expect(parseBoost('-3')).toBe(0)
    expect(parseBoost('Infinity')).toBe(0)
    expect(parseBoost('x')).toBe(0)
    expect(parseBoost(undefined)).toBe(0)
  })
})

describe('questions about what the assistant said', () => {
  it.each([
    'What was your recommendation for dinner?',
    'what did you recommend for dinner?',
    'Can you remind me what you suggested for the trip?',
    'You told me a book title last week, what was it?',
    "what were your tips for sleeping better?",
    "Which restaurant you've recommended did I like?",
    'Did you mention a good hiking trail?',
    'What fix did you come up with for my Wi-Fi?',
    'What did you first explicitly recommend for dinner?',
  ])('detects %j', (q) => {
    expect(asksAssistant(q)).toBe(true)
  })

  it.each([
    'Did you know where I gave my talk?',
    'Can you tell me where I studied?',
    'Do you remember which gift I gave my sister?',
    'where did I study?',
    'How many books did I list as favourites?',
    'What did I say about your recommendation to switch banks?',
    'What did I mention about your recommendation?',
  ])('does not flag %j', (q) => {
    expect(asksAssistant(q)).toBe(false)
  })
})

describe('query cap for the re-ranker', () => {
  it('leaves short queries alone', () => {
    expect(capQuery('  where did I study?  ')).toBe('where did I study?')
  })

  it('keeps a question at the end of a long paste', () => {
    const out = capQuery('filler words here '.repeat(60) + 'so where did I study?')
    expect(out.length).toBeLessThanOrEqual(MAX_QUERY_CHARS)
    expect(out.endsWith('so where did I study?')).toBe(true)
  })

  it('keeps a question at the start of a long paste', () => {
    const out = capQuery('Which hotel did I book in Kyoto? Here is the itinerary:\n' + 'Train departs at 9.\n'.repeat(40))
    expect(out.length).toBeLessThanOrEqual(MAX_QUERY_CHARS)
    expect(out.startsWith('Which hotel did I book in Kyoto?')).toBe(true)
  })

  it('cuts a query with no spaces to just under the cap', () => {
    const n = capQuery('x'.repeat(2000)).length
    expect(n).toBeLessThanOrEqual(MAX_QUERY_CHARS)
    expect(n).toBeGreaterThan(MAX_QUERY_CHARS - 5)
  })
})

describe('bench resume settings', () => {
  const base = { embed: true, rerank: true, rerankerModel: 'm', topN: 30, userBoost: 0, input: 'abc' }

  it('refuses rows made from a different input file', () => {
    expect(resumeMismatch(benchSettings({ ...base, input: 'old' }), benchSettings(base))).toContain('input was "old"')
  })

  it('accepts identical settings', () => {
    expect(resumeMismatch(benchSettings(base), benchSettings(base))).toBeNull()
  })

  it('refuses rows made with other settings, and says which', () => {
    const msg = resumeMismatch(benchSettings({ ...base, topN: 50 }), benchSettings(base))
    expect(msg).toContain('topN was 50, now 30')
  })

  it('refuses rows with no saved settings', () => {
    expect(resumeMismatch(null, benchSettings(base))).toMatch(/no saved settings/)
  })
})
describe('MEMORY_MAX_HITS', () => {
  afterEach(() => vi.unstubAllEnvs())

  it.each(['1', '5'])('accepts %s', (value) => {
    vi.stubEnv('MEMORY_MAX_HITS', value)
    expect(config.memoryMaxHits).toBe(Number(value))
  })

  it.each([undefined, '', 'NaN', '-1', '0', '2.5', 'Infinity', '9007199254740992'])(
    'uses the default for %s',
    (value) => {
      vi.stubEnv('MEMORY_MAX_HITS', value)
      expect(config.memoryMaxHits).toBeUndefined()
    },
  )
})
