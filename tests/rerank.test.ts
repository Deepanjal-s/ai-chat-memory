import { describe, expect, it } from 'vitest'
import { rerankIds, userTurnBoost, type Reranker } from '../src/lib/rerank'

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
