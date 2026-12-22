import { AsyncLocalStorage } from 'node:async_hooks'
import { ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, type Attributes, type Span } from '@opentelemetry/api'
import type { ReadableSpan, SpanExporter, SpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { config } from './config'

/**
 * Optional OpenTelemetry tracing of each recall (TRACING=local | otlp): which messages were found, how long every
 * step took, and how many tokens the AI call used.
 *
 * Attributes hold ids, scores, counts, timings and model names only. Never put a question, message text, title or
 * error message in one: errors can quote the text that caused them, so only the error type is kept.
 *
 * The tracer provider is deliberately not registered as the global one. Next.js sends its own request spans to a
 * global provider, and those carry the page URL, which on the search page contains the query.
 */
export interface TraceSpan {
  id: string
  parentId: string | null
  name: string
  offsetMs: number
  durationMs: number
  attributes: Attributes
  error: boolean
}

export interface RecallTrace {
  traceId: string
  name: string
  startedAt: string
  durationMs: number
  error: boolean
  /** In start order; the first one is the whole recall. */
  spans: TraceSpan[]
}

export interface SpanHandle {
  set(attributes: Attributes): void
}

/** Traces kept in memory for the Traces page. They are lost on restart. */
export const MAX_TRACES = 50
/** Unfinished traces held at once, so a step that outlives its recall cannot pile up. */
const MAX_OPEN = 500
/** Found messages listed per search. */
export const MAX_TRACED_HITS = 20

interface State {
  key: string
  provider: TracerProvider
  traces: RecallTrace[]
  lastExport: { at: string; ok: boolean } | null
}

// On globalThis because Next.js can load this module more than once (pages, routes, instrumentation).
const g = globalThis as unknown as { __aimTrace?: Promise<State>; __aimTraceKey?: string; __aimSpan?: AsyncLocalStorage<Span> }
const active = (g.__aimSpan ??= new AsyncLocalStorage<Span>())
const NOOP: SpanHandle = { set() {} }

function getState(): Promise<State> {
  const key = `${config.tracing} ${config.otlpEndpoint}`
  if (!g.__aimTrace || g.__aimTraceKey !== key) {
    g.__aimTraceKey = key
    const state = createState(key)
    g.__aimTrace = state
    // Try again next time if the SDK could not be loaded.
    state.catch(() => {
      if (g.__aimTrace === state) g.__aimTrace = undefined
    })
  }
  return g.__aimTrace
}

/** The SDK is only loaded when tracing is on. */
async function createState(key: string): Promise<State> {
  const { BatchSpanProcessor, TracerProvider } = await import('@opentelemetry/sdk-trace')
  const { resourceFromAttributes } = await import('@opentelemetry/resources')
  const state: State = { key, provider: null as never, traces: [], lastExport: null }
  const spanProcessors: SpanProcessor[] = [memoryProcessor(state)]
  if (config.tracing === 'otlp' && config.otlpEndpointValid) {
    const { OTLPTraceExporter } = await import('@opentelemetry/exporter-trace-otlp-http')
    spanProcessors.push(new BatchSpanProcessor({ exporter: watched(new OTLPTraceExporter(), state) }))
  }
  state.provider = new TracerProvider({
    resource: resourceFromAttributes({ 'service.name': process.env.OTEL_SERVICE_NAME || 'ai-chat-memory' }),
    spanProcessors,
  })
  return state
}

/** Remembers whether the last export worked, so a wrong endpoint shows on the Traces page instead of failing silently. */
function watched(exporter: SpanExporter, state: State): SpanExporter {
  return {
    export: (spans, done) =>
      exporter.export(spans, (result) => {
        state.lastExport = { at: new Date().toISOString(), ok: result.code === 0 }
        done(result)
      }),
    shutdown: () => exporter.shutdown(),
    forceFlush: async () => exporter.forceFlush?.(),
  }
}

const ms = ([s, n]: readonly [number, number]) => s * 1000 + n / 1e6

function memoryProcessor(state: State): SpanProcessor {
  const open = new Map<string, ReadableSpan[]>()
  // Start times can tie, so remember the real order. Weak, so spans that never end are not kept.
  const startOrder = new WeakMap<ReadableSpan, number>()
  let started = 0
  return {
    onStart(span) {
      startOrder.set(span, started++)
    },
    onEnd(span) {
      const { traceId } = span.spanContext()
      const spans = open.get(traceId) ?? []
      spans.push(span)
      open.set(traceId, spans)
      if (span.parentSpanContext) {
        if (open.size > MAX_OPEN) open.delete(open.keys().next().value!)
        return
      }
      open.delete(traceId)
      const start = ms(span.startTime)
      state.traces.unshift({
        traceId,
        name: span.name,
        startedAt: new Date(start).toISOString(),
        durationMs: ms(span.duration),
        error: span.status.code === SpanStatusCode.ERROR,
        spans: spans
          .sort((a, b) => (startOrder.get(a) ?? 0) - (startOrder.get(b) ?? 0))
          .map((s) => ({
            id: s.spanContext().spanId,
            parentId: s.parentSpanContext?.spanId ?? null,
            name: s.name,
            offsetMs: Math.max(0, ms(s.startTime) - start),
            durationMs: ms(s.duration),
            attributes: s.attributes,
            error: s.status.code === SpanStatusCode.ERROR,
          })),
      })
      state.traces.length = Math.min(state.traces.length, MAX_TRACES)
    },
    async forceFlush() {},
    async shutdown() {
      open.clear()
    },
  }
}

async function run<T>(name: string, attributes: Attributes, kind: SpanKind, fn: (span: SpanHandle) => Promise<T>): Promise<T> {
  let span: Span
  try {
    const { provider } = await getState()
    const parent = active.getStore()
    const context = parent ? trace.setSpan(ROOT_CONTEXT, parent) : ROOT_CONTEXT
    span = provider.getTracer('ai-chat-memory').startSpan(name, { kind, attributes }, context)
  } catch {
    return fn(NOOP) // Tracing must never break a search.
  }
  try {
    return await active.run(span, () => fn({ set: (a) => void span.setAttributes(a) }))
  } catch (e) {
    span.setStatus({ code: SpanStatusCode.ERROR })
    span.setAttribute('error.type', e instanceof Error ? e.name : typeof e)
    throw e
  } finally {
    span.end()
  }
}

/** Runs `fn` as one recall, or as a step when it is called inside another recall. */
export function recall<T>(name: string, attributes: Attributes, fn: (span: SpanHandle) => Promise<T>): Promise<T> {
  return config.tracing === 'none' ? fn(NOOP) : run(name, attributes, SpanKind.INTERNAL, fn)
}

/** Runs `fn` as a step of the current recall. Outside one (e.g. background indexing) nothing is traced. */
export function step<T>(name: string, attributes: Attributes, fn: (span: SpanHandle) => Promise<T>, kind = SpanKind.INTERNAL): Promise<T> {
  return config.tracing === 'none' || !active.getStore() ? fn(NOOP) : run(name, attributes, kind, fn)
}

/** The requested model itself or a numbered release of it (gemini-x-001), not a sibling such as gemini-x-lite. */
const sameModel = (requested: string, answeredBy: string) =>
  answeredBy === requested || (answeredBy.startsWith(`${requested}-`) && /^\d{3,}$/.test(answeredBy.slice(requested.length + 1)))

/** Adds the AI call's token counts to the current step, and its cost when prices are set and the requested model answered. */
export function traceUsage(u: { input?: number | null; output?: number | null; requested: string; answeredBy?: string }): void {
  const span = active.getStore()
  if (!span) return
  if (u.answeredBy) span.setAttribute('gen_ai.response.model', u.answeredBy)
  if (u.input == null || u.output == null) return
  span.setAttributes({ 'gen_ai.usage.input_tokens': u.input, 'gen_ai.usage.output_tokens': u.output })
  const price = config.aiPrice
  if (price && sameModel(u.requested, u.answeredBy ?? u.requested)) {
    span.setAttribute('recall.cost_usd', (u.input * price.input + u.output * price.output) / 1e6)
  }
}

export async function recentTraces(): Promise<{ traces: RecallTrace[]; lastExport: State['lastExport'] }> {
  if (config.tracing === 'none') return { traces: [], lastExport: null }
  try {
    const { traces, lastExport } = await getState()
    return { traces: [...traces], lastExport }
  } catch {
    return { traces: [], lastExport: null }
  }
}

/** Sends spans still waiting for the next batch. */
export async function flushTraces(): Promise<void> {
  if (config.tracing !== 'none') await (await getState()).provider.forceFlush()
}
