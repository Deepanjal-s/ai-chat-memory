import { config } from './config'

/**
 * Second-stage re-ranking: a cross-encoder reads the query and each candidate message together and scores how well
 * the message answers it. Slower than BM25 or embeddings per message, so it only re-orders the top few fused hits.
 * Measured on LongMemEval_s with memory-recall-bench (bge-reranker-v2-m3 on the top 100 of a BM25 + embedding hybrid):
 * all-evidence recall at a 4k-token budget rose from 63.0% to 71.4%, and judged answer accuracy improved.
 */
export interface Reranker {
  name: string
  model: string
  /** One relevance score per document, higher is better. */
  score(query: string, docs: string[]): Promise<number[]>
}

export function getReranker(): Reranker | null {
  return config.reranker === 'local' ? localReranker(config.rerankerModel) : null
}

type Tokenizer = (
  text: string[],
  opts: { text_pair: string[]; padding: boolean; truncation: boolean; max_length?: number },
) => Record<string, unknown>
type Classifier = (inputs: Record<string, unknown>) => Promise<{ logits: { tolist(): number[][] } }>
const loaded = new Map<string, Promise<{ tokenizer: Tokenizer; model: Classifier }>>()

/** Cross-encoder run on this machine with transformers.js (ONNX, CPU). No message text leaves the computer. */
export function localReranker(model: string, batchSize = 16, maxLength = 512): Reranker {
  const load = () => {
    let p = loaded.get(model)
    if (!p) {
      p = import('@huggingface/transformers')
        .catch(() => {
          throw new Error('RERANKER=local needs the optional package: npm install @huggingface/transformers')
        })
        .then(async ({ AutoTokenizer, AutoModelForSequenceClassification }) => ({
          tokenizer: (await AutoTokenizer.from_pretrained(model)) as unknown as Tokenizer,
          model: (await AutoModelForSequenceClassification.from_pretrained(model, { dtype: 'q8' })) as unknown as Classifier,
        }))
      p.catch(() => loaded.delete(model)) // a failed load can be retried
      loaded.set(model, p)
    }
    return p
  }
  return {
    name: 'local',
    model,
    async score(query, docs) {
      if (!docs.length) return []
      const { tokenizer, model: m } = await load()
      const out: number[] = []
      for (let i = 0; i < docs.length; i += batchSize) {
        const batch = docs.slice(i, i + batchSize)
        const inputs = tokenizer(new Array(batch.length).fill(query), {
          text_pair: batch,
          padding: true,
          truncation: true,
          max_length: maxLength,
        })
        const { logits } = await m(inputs)
        for (const row of logits.tolist()) out.push(row[row.length - 1])
      }
      return out
    },
  }
}

/**
 * Re-orders the first `topN` ids by reranker score; the rest keep their order after them. Ties keep the original order,
 * so a reranker that scores everything equal changes nothing. `boostOf` adds a constant per id to its score (used for
 * the optional user-turn prior, see `userTurnBoost`).
 */
export async function rerankIds(
  reranker: Reranker,
  query: string,
  ids: number[],
  textOf: (ids: number[]) => Promise<Map<number, string>>,
  topN: number,
  boostOf: (id: number) => number = () => 0,
): Promise<number[]> {
  const head = ids.slice(0, topN)
  if (head.length < 2) return ids
  const texts = await textOf(head)
  const scores = await reranker.score(
    query,
    head.map((id) => texts.get(id) ?? ''),
  )
  const order = head.map((id, i) => ({ id, i, s: scores[i] + boostOf(id) })).sort((a, b) => b.s - a.s || a.i - b.i)
  return [...order.map((o) => o.id), ...ids.slice(topN)]
}

/** Questions about what the assistant said ("what did you recommend ...") get no user-turn boost. */
const ASKS_ASSISTANT = /\byou\b.*\b(said|say|told|tell|mention|recommend|suggest|gave|give|list|provide|explain)/i

/**
 * Score bonus for the user's own messages. Most questions to a chat memory are about the user ("where did I ...?"),
 * and web-trained re-rankers favour long, on-topic assistant replies. On LongMemEval (bench, all 479) a bonus of 3
 * raised all-evidence recall at 4k from 70.6% to 72.9%; it did not help at 8k or 16k. Off (0) by default.
 */
export function userTurnBoost(query: string, role: string | null, boost: number): number {
  if (!boost || role !== 'user' || ASKS_ASSISTANT.test(query)) return 0
  return boost
}
