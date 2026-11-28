import os from 'node:os'
import path from 'node:path'

function env(name: string, fallback = ''): string {
  const v = process.env[name]
  return v === undefined || v === '' ? fallback : v
}

export const config = {
  get dataDir() {
    return path.resolve(env('DATA_DIR', './data'))
  },
  get databaseUrl() {
    return env('DATABASE_URL')
  },
  get rawDir() {
    return path.join(this.dataDir, 'raw')
  },
  get uploadDir() {
    return path.join(this.dataDir, 'uploads')
  },
  get pgliteDir() {
    return path.join(this.dataDir, 'pglite')
  },
  get passwordHash() {
    return env('APP_PASSWORD_HASH')
  },
  get sessionSecret() {
    return env('SESSION_SECRET')
  },
  get sessionTtlHours() {
    return Number(env('SESSION_TTL_HOURS', '12'))
  },
  get embeddingProvider() {
    return env('EMBEDDING_PROVIDER', 'none') as 'none' | 'voyage' | 'local'
  },
  /** Defaults follow the provider: voyage-3.5 (1024) for Voyage, bge-small-en-v1.5 (384) on this machine. */
  get embeddingModel() {
    return env('EMBEDDING_MODEL', this.embeddingProvider === 'local' ? 'Xenova/bge-small-en-v1.5' : 'voyage-3.5')
  },
  get embeddingDim() {
    return Number(env('EMBEDDING_DIM', this.embeddingProvider === 'local' ? '384' : '1024'))
  },
  /** Optional cross-encoder re-ranking of the top search hits, on this machine (see src/lib/rerank.ts). */
  get reranker() {
    return env('RERANKER', 'none') as 'none' | 'local'
  },
  get rerankerModel() {
    return env('RERANKER_MODEL', 'Xenova/ms-marco-MiniLM-L-6-v2')
  },
  get rerankTopN() {
    return parseTopN(env('RERANK_TOP_N', '30'))
  },
  get memoryMaxHits() {
    const n = Number(env('MEMORY_MAX_HITS'))
    return Number.isSafeInteger(n) && n >= 1 ? n : undefined
  },
  /** Score bonus for the user's own messages when re-ranking (0 = off; 3 measured best on LongMemEval). */
  get rerankUserBoost() {
    return parseBoost(env('RERANK_USER_BOOST', '0'))
  },
  get voyageApiKey() {
    return env('VOYAGE_API_KEY')
  },
  /** Folder checked for new ChatGPT export ZIPs. Defaults to the user's Downloads folder. */
  get watchDir() {
    return path.resolve(env('WATCH_DIR', path.join(os.homedir(), 'Downloads')))
  },
  get watchEnabled() {
    return env('WATCH_ENABLED', 'true') !== 'false'
  },
  get watchIntervalSeconds() {
    return Math.max(10, Number(env('WATCH_INTERVAL_SECONDS', '30')))
  },
  get watchSourceLabel() {
    return env('WATCH_SOURCE_LABEL', 'ChatGPT')
  },
  /**
   * 'anthropic' (Claude) or 'gemini' (Google) receive conversation excerpts for extraction, answers and documents;
   * 'none' keeps all data local.
   */
  get aiProvider() {
    return env('AI_PROVIDER', 'none') as 'none' | 'anthropic' | 'gemini'
  },
  get aiModel() {
    return env('AI_MODEL', this.aiProvider === 'gemini' ? 'gemini-3.5-flash' : 'claude-opus-5-5')
  },
  get anthropicApiKey() {
    return env('ANTHROPIC_API_KEY')
  },
  get geminiApiKey() {
    return env('GEMINI_API_KEY')
  },
  get backupDir() {
    return path.resolve(env('BACKUP_DIR', path.join(this.dataDir, 'backups')))
  },
  get backupKeep() {
    return Math.max(1, Number(env('BACKUP_KEEP', '7')))
  },
  get documentsDir() {
    return path.join(this.dataDir, 'documents')
  },
  get logDir() {
    return path.join(this.dataDir, 'logs')
  },
  /** Dashboard reminds the user to request a fresh export after this many days. */
  get exportReminderDays() {
    return Number(env('EXPORT_REMINDER_DAYS', '30'))
  },
}

/** RERANK_TOP_N: a whole number of at least 2; anything else (e.g. a typo) falls back to 30 rather than turning re-ranking off. */
export function parseTopN(raw: string | undefined): number {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 2 ? Math.floor(n) : 30
}

/** RERANK_USER_BOOST: a finite score bonus of 0 or more; anything else is off (0). */
export function parseBoost(raw: string | undefined): number {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : 0
}
