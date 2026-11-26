import { describe, expect, it } from 'vitest'
import { rerankIds, type Reranker } from '../src/lib/rerank'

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
