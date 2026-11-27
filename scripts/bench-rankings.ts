/**
 * Produces a rankings file for memory-recall-bench (https://github.com/Deepanjal-s/memory-recall-bench),
 * so this app's real retrieval can be measured on LongMemEval.
 *
 *   npx tsx scripts/bench-rankings.ts convs.jsonl rankings.json [--limit N] [--embed] [--rerank [--top-n 30]] [--force-resume]
 *
 * For each benchmark conversation: a fresh in-memory database, each session imported as one ChatGPT
 * conversation through the normal import pipeline, then the question run through the app's own `search()`.
 * Output: { "<conversation id>": ["<message id>", ...best first...] }.
 * Keyword search only by default. With --embed, chunks are also embedded with the on-device provider
 * (EMBEDDING_PROVIDER=local, bge-small) and search runs as the app does with semantic search enabled.
 * With --rerank, the top hits are re-ranked by the on-device cross-encoder (RERANKER=local).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { benchSettings, rankConversation, resumeMismatch, type BenchConversation } from '../src/lib/bench'
import { config } from '../src/lib/config'
import { localProvider } from '../src/lib/indexing/embeddings'
import { localReranker } from '../src/lib/rerank'

async function main() {
  const args = process.argv.slice(2)
  const [input, output] = args.filter((a, i) => !a.startsWith('--') && !['--limit', '--top-n'].includes(args[i - 1]))
  const li = process.argv.indexOf('--limit')
  const limit = li >= 0 ? Number(process.argv[li + 1]) : Infinity
  const provider = process.argv.includes('--embed') ? localProvider('Xenova/bge-small-en-v1.5', 384) : null
  const reranker = process.argv.includes('--rerank')
    ? localReranker(process.env.RERANKER_MODEL || 'Xenova/ms-marco-MiniLM-L-6-v2')
    : null
  const ti = process.argv.indexOf('--top-n')
  const topN = ti >= 0 ? Number(process.argv[ti + 1]) : 30
  if (!input || !output) {
    console.error('Usage: npx tsx scripts/bench-rankings.ts convs.jsonl rankings.json [--limit N] [--embed]')
    process.exit(1)
  }
  // Resume: conversations already in the output file (from a checkpoint) are skipped, but only when they were made
  // with the same settings. The settings live next to the output (the output itself must stay a plain rankings map).
  const settings = benchSettings({
    embed: !!provider,
    rerank: !!reranker,
    rerankerModel: reranker?.model ?? null,
    topN: reranker ? topN : null,
    userBoost: reranker ? config.rerankUserBoost : null,
    input: await sha256File(input), // an edited question under the same conversation id must not reuse old rows
  })
  const settingsFile = `${output}.settings.json`
  const rankings: Record<string, string[]> = fs.existsSync(output) ? JSON.parse(fs.readFileSync(output, 'utf8')) : {}
  const resumed = Object.keys(rankings).length
  let mixed = false
  if (resumed) {
    let saved: unknown = null
    try {
      saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
    } catch {
      // missing or unreadable (e.g. cut off by a crash): treated as "no saved settings"
    }
    const problem = resumeMismatch(saved, settings)
    if (problem && !process.argv.includes('--force-resume')) {
      console.error(`refusing to resume ${output}: ${problem}. Delete it (and ${settingsFile}) to start over,`)
      console.error('or pass --force-resume if you are sure the existing rows match.')
      process.exit(1)
    }
    mixed = !!problem
    console.error(`resuming: ${resumed} conversations already ranked`)
  }
  // A forced resume over different settings leaves rows from two runs, so no settings may vouch for the file:
  // remove the sidecar, and every later resume of it needs --force-resume again.
  if (mixed) fs.rmSync(settingsFile, { force: true })
  else fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2))
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-bench-'))
  const started = Date.now()
  let lineNo = 0
  try {
    const lines = readline.createInterface({ input: fs.createReadStream(input, 'utf8'), crlfDelay: Infinity })
    for await (const line of lines) {
      if (!line.trim()) continue
      if (Object.keys(rankings).length >= limit) break
      lineNo += 1
      let conv: BenchConversation
      try {
        conv = JSON.parse(line) as BenchConversation
      } catch (e) {
        throw new Error(`Line ${lineNo} of ${input} is not valid JSON (was it written with raw U+2028 characters?): ${e}`)
      }
      if (conv.id in rankings) continue
      rankings[conv.id] = await rankConversation(conv, workDir, provider, reranker, topN)
      const n = Object.keys(rankings).length
      if (n % (provider ? 1 : 10) === 0) {
        fs.writeFileSync(output, JSON.stringify(rankings)) // checkpoint: a crash keeps finished work
        console.error(`${n} conversations (${((Date.now() - started) / 1000).toFixed(0)}s)`)
      }
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true })
  }
  fs.writeFileSync(output, JSON.stringify(rankings))
  console.error(`wrote ${Object.keys(rankings).length} rankings to ${output}`)
}

function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256')
    fs.createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject)
  })
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
