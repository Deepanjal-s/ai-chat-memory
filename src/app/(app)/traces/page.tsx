import Link from 'next/link'
import type { Attributes } from '@opentelemetry/api'
import { requirePageLogin } from '@/lib/auth'
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui'
import { config } from '@/lib/config'
import { fmtDateTime, fmtNum } from '@/lib/format'
import { MAX_TRACES, recentTraces, type RecallTrace, type TraceSpan } from '@/lib/trace'

const LABEL: Record<string, string> = {
  'recall.ask': 'Question',
  'recall.search': 'Search',
  'recall.document': 'Document',
  'recall.retrieve': 'Collect sources',
  'recall.detect_entities': 'Match projects',
  'recall.knowledge': 'Decisions & tasks',
  'recall.ai_call': 'AI call',
  'search.keyword': 'Keyword (BM25)',
  'search.embed_query': 'Embed question',
  'search.vector': 'Vector search',
  'search.rerank': 'Re-rank',
  'search.snippets': 'Load snippets',
  'search.titles': 'Match titles',
}

const fmtMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : ms >= 10 ? `${Math.round(ms)} ms` : `${ms.toFixed(1)} ms`)
const num = (v: unknown) => (typeof v === 'number' ? v : null)
const list = <T,>(v: unknown) => (Array.isArray(v) ? (v as T[]) : [])

/** The origin only: a collector URL can hold a key in its path or query. */
function origin(url: string): string {
  return new URL(url).origin
}

function detail(a: Attributes): string {
  const parts: string[] = []
  if (num(a['recall.found']) !== null) parts.push(`${fmtNum(num(a['recall.found']))} found`)
  if (num(a['recall.reranked']) !== null) parts.push(`${a['recall.reranked']} re-ranked`)
  if (a['gen_ai.request.model']) parts.push(String(a['gen_ai.response.model'] ?? a['gen_ai.request.model']))
  if (num(a['gen_ai.usage.input_tokens']) !== null) {
    parts.push(`${fmtNum(num(a['gen_ai.usage.input_tokens']))} tokens in, ${fmtNum(num(a['gen_ai.usage.output_tokens']))} out`)
  }
  if (num(a['recall.cost_usd']) !== null) parts.push(`up to $${num(a['recall.cost_usd'])!.toFixed(5)}`)
  if (a['error.type']) parts.push(String(a['error.type']))
  return parts.join(' · ')
}

function depth(span: TraceSpan, byId: Map<string, TraceSpan>): number {
  let d = 0
  for (let p = span.parentId; p && byId.has(p); p = byId.get(p)!.parentId) d++
  return d
}

/** What the answer was written from, numbered like its [S#] citations. */
function Sources({ a }: { a: Attributes }) {
  const types = list<string>(a['recall.source.types'])
  if (!types.length) return null
  const ids = list<number>(a['recall.source.message_ids'])
  const conversations = list<number>(a['recall.source.conversation_ids'])
  const cited = new Set(list<number>(a['recall.sources.cited']))
  return (
    <details className="border-t border-line px-4 py-2 text-xs">
      <summary className="cursor-pointer text-ink-2">Sources used for the answer ({types.length})</summary>
      <ol className="mt-2 grid gap-x-6 gap-y-1 tabular-nums sm:grid-cols-2">
        {types.map((type, i) => (
          <li key={i} className="flex flex-wrap items-center gap-x-2">
            <span className="text-ink-3">[S{i + 1}]</span>
            {type === 'item' ? 'Decision or task from' : 'Message'}
            <Link href={`/conversations/${conversations[i]}#m-${ids[i]}`} className="text-accent">#{ids[i]}</Link>
            {cited.has(i + 1) && <Badge tone="ok">cited</Badge>}
          </li>
        ))}
      </ol>
    </details>
  )
}

function Hits({ a, whole }: { a: Attributes; whole: boolean }) {
  const ids = list<number>(a['recall.hit.message_ids'])
  if (!ids.length) return null
  const conversations = list<number>(a['recall.hit.conversation_ids'])
  const scores = list<number>(a['recall.hit.scores'])
  const matched = list<string>(a['recall.hit.matched_by'])
  const before = list<number>(a['recall.hit.rank_before_rerank'])
  const reordered = before.some((rank, i) => rank !== i + 1)
  return (
    <details className="border-t border-line px-4 py-2 text-xs">
      <summary className="cursor-pointer text-ink-2">{whole ? 'Messages found' : 'Search results before filtering'} (top {ids.length})</summary>
      <div className="overflow-x-auto">
        <table className="mt-2 w-full">
          <thead className="text-left text-ink-3">
            <tr>
              <th className="py-1 pr-3">Rank</th>
              <th className="pr-3">Message</th>
              <th className="pr-3">Matched by</th>
              <th className="pr-3 text-right">Fused score</th>
              {reordered && <th className="text-right">Rank before re-ranking</th>}
            </tr>
          </thead>
          <tbody>
            {ids.map((id, i) => (
              <tr key={id} className="border-t border-line tabular-nums">
                <td className="py-1 pr-3">{i + 1}</td>
                <td className="pr-3">
                  <Link href={`/conversations/${conversations[i]}#m-${id}`} className="text-accent">#{id}</Link>
                </td>
                <td className="pr-3">{matched[i]}</td>
                <td className="pr-3 text-right">{scores[i]}</td>
                {reordered && <td className="text-right">{before[i]}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

function TraceCard({ t }: { t: RecallTrace }) {
  const byId = new Map(t.spans.map((s) => [s.id, s]))
  const total = Math.max(t.durationMs, 0.001)
  const root = t.spans[0].attributes
  const cited = list<number>(root['recall.sources.cited'])
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
          {LABEL[t.name] ?? t.name}
          {t.error && <Badge tone="bad">failed</Badge>}
          {num(root['recall.sources.used']) !== null && <Badge>{String(root['recall.sources.used'])} sources</Badge>}
          {cited.length > 0 && <Badge tone="ok">cited {cited.map((n) => `[S${n}]`).join(' ')}</Badge>}
        </h2>
        <span className="text-xs tabular-nums text-ink-3">{fmtDateTime(t.startedAt)} · {fmtMs(t.durationMs)}</span>
      </div>
      <ul className="space-y-1.5 px-4 py-3 text-xs">
        {t.spans.map((s) => (
          <li key={s.id} className="grid grid-cols-[9rem_1fr_4rem] items-center gap-x-3 sm:grid-cols-[11rem_1fr_4rem_16rem]">
            <span className="truncate text-ink-2" style={{ paddingLeft: `${depth(s, byId) * 0.75}rem` }}>{LABEL[s.name] ?? s.name}</span>
            <span className="relative h-2.5 rounded bg-panel-2" aria-hidden>
              <span
                className={`absolute inset-y-0 rounded ${s.error ? 'bg-bad' : 'bg-accent'}`}
                style={{ left: `${Math.min(99, (s.offsetMs / total) * 100)}%`, width: `${Math.min(100, (s.durationMs / total) * 100)}%`, minWidth: 2 }}
              />
            </span>
            <span className="text-right tabular-nums text-ink">{fmtMs(s.durationMs)}</span>
            <span className="col-span-3 truncate text-ink-3 sm:col-span-1">{detail(s.attributes)}</span>
          </li>
        ))}
      </ul>
      <Sources a={root} />
      {t.spans.filter((s) => s.name === 'recall.search').map((s) => <Hits key={s.id} a={s.attributes} whole={!s.parentId} />)}
    </Card>
  )
}

export default async function TracesPage() {
  await requirePageLogin()
  const mode = config.tracing
  const { traces, lastExport } = await recentTraces()
  return (
    <>
      <PageHeader
        title="Recall traces"
        subtitle={`The last ${MAX_TRACES} searches, questions and documents, step by step. Traces hold ids, scores, timings and token counts, never your questions or messages.`}
      />
      {mode === 'otlp' && !config.otlpEndpointValid && (
        <p className="mb-4 text-sm text-warn">The collector address is not a valid http(s) URL, so nothing is sent. Check <code>OTEL_EXPORTER_OTLP_ENDPOINT</code>.</p>
      )}
      {mode === 'otlp' && config.otlpEndpointValid && (
        <p className="mb-4 text-sm text-ink-2">
          Also sent to <code>{origin(config.otlpEndpoint)}</code>.{' '}
          {!lastExport ? 'Nothing sent yet.' : lastExport.ok ? `Last sent ${fmtDateTime(lastExport.at)}.` : <span className="text-warn">The last attempt failed ({fmtDateTime(lastExport.at)}).</span>}
        </p>
      )}
      {mode === 'none' ? (
        <EmptyState title="Tracing is off">Set <code>TRACING=local</code> and restart to see how each answer was found.</EmptyState>
      ) : traces.length === 0 ? (
        <EmptyState title="No traces yet">Search or ask a question, then come back. Traces are kept in memory until the app restarts.</EmptyState>
      ) : (
        <div className="space-y-4">{traces.map((t) => <TraceCard key={t.traceId} t={t} />)}</div>
      )}
    </>
  )
}
