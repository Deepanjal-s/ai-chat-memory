# ai-chat-memory

**A self-hosted, searchable memory of your ChatGPT history that answers questions only from what was actually said,
with a citation to the exact message.** Retrieval changes are measured on the 479 labelled LongMemEval_s questions
with [memory-recall-bench](https://github.com/Deepanjal-s/memory-recall-bench), so each result below has a number and a source.

Write-up: [I gave my chatbot 4x more memory. It answered no better.](https://dev.to/deepanjal_shukla/i-gave-my-chatbot-4x-more-memory-it-answered-no-better-g04)

## Measured results

"Recall" = at least one message that answers the question makes it into a context of N tokens. "All evidence" = at least one
answer message from **every** session the question needs. Sources are pinned lines of the bench's
[`results/README.md`](https://github.com/Deepanjal-s/memory-recall-bench/blob/0253d6edabce32bb61e26b7a82e99a15c792383e/results/README.md).

| Change | Setting | Before → after | Source |
|---|---|---|---|
| BM25 re-ranks the Postgres keyword hits (was `ts_rank_cd`) | 479 q, 4k, any evidence | **56% → 85%**; all evidence 28% → 61%, with 163 questions fixed / 8 broken on all evidence | [L96-L102](https://github.com/Deepanjal-s/memory-recall-bench/blob/0253d6edabce32bb61e26b7a82e99a15c792383e/results/README.md#L96-L102) |
| On-device cross-encoder re-ranks the top 30 (`Xenova/ms-marco-MiniLM-L-6-v2`, ~23 MB, CPU) | 479 q, 4k, all evidence | **60.8 → 70.1** (55 fixed / 10 broken); median 3.3 s per search on a laptop CPU, so **off by default** | [L112-L120](https://github.com/Deepanjal-s/memory-recall-bench/blob/0253d6edabce32bb61e26b7a82e99a15c792383e/results/README.md#L112-L120) |
| Embedding units cut from 4,000 to 1,500 characters (bge-small reads ~512 tokens) | 60 q, 4k | preference 77% → **83%**; multi-session all evidence 30% → **40%**; all evidence over the 60: 7 fixed / 2 broken (small n) | [L233-L241](https://github.com/Deepanjal-s/memory-recall-bench/blob/0253d6edabce32bb61e26b7a82e99a15c792383e/results/README.md#L233-L241) |
| `RERANK_USER_BOOST=3`: bonus for the user's own turns when re-ranking | 479 q, 4k, all evidence (GPU copy) | 70.6 → **72.9** (16 fixed / 5 broken, p=0.03; held-out half 72.8 → 75.7, p=0.07); flat at 8k, 89.1 → 88.3 at 16k; off by default | [L171-L183](https://github.com/Deepanjal-s/memory-recall-bench/blob/0253d6edabce32bb61e26b7a82e99a15c792383e/results/README.md#L171-L183) |

Negative results are kept too: re-ranking 100 hits instead of 30 adds 1.4 points at 4k for ~3x the latency
([L130-L137](https://github.com/Deepanjal-s/memory-recall-bench/blob/0253d6edabce32bb61e26b7a82e99a15c792383e/results/README.md#L130-L137)), and five larger re-rankers (up to 568M parameters) score no higher at 4k
([L145-L164](https://github.com/Deepanjal-s/memory-recall-bench/blob/0253d6edabce32bb61e26b7a82e99a15c792383e/results/README.md#L145-L164)),
and packing that lifts 4k all-evidence recall 72.9 → 83.1 left answer accuracy flat (64.3 → 63.3, p=0.64, Qwen3-4B
reader; [L216-L220](https://github.com/Deepanjal-s/memory-recall-bench/blob/0253d6edabce32bb61e26b7a82e99a15c792383e/results/README.md#L216-L220)).

## How it works

```mermaid
flowchart LR
  A[ChatGPT export ZIP<br/>or browser extension] --> B[Import: normalise,<br/>dedupe, keep originals]
  B --> C[Chunk: embedding units<br/>of up to 1,500 chars]
  C --> D1[Keyword: Postgres candidates<br/>ordered by BM25]
  C --> D2[Optional embeddings<br/>local bge-small or Voyage]
  D1 --> E[RRF fusion]
  D2 --> E
  E --> F[Optional cross-encoder<br/>re-rank of top N]
  F --> G[Pack into the<br/>context budget]
  G --> H[LLM answer with<br/>verified citations]
```

- **Archive:** every message version is stored; original exports are kept read-only; nothing is deleted.
- **Knowledge:** summaries, projects, decisions and tasks, each with a word-for-word quote that a plain text check
  (not AI) verifies against the source message.
- **Answers and documents:** cited answers (citations to sources that don't exist are removed), plus PDF/DOCX/Markdown
  reports. Works with no AI at all (`AI_PROVIDER=none`, rule-based) or with Gemini/Claude.
- Design: [ARCHITECTURE.md](ARCHITECTURE.md). Collecting conversations, and what ChatGPT does not allow:
  [CAPTURE_RESEARCH.md](CAPTURE_RESEARCH.md).

## Quickstart (one PC, no Docker)

Requires Node.js 22.15+. The database is embedded (PGlite, a full PostgreSQL).

```bash
npm install
npm run hash-password -- "a long password of your choice"
```

Copy `.env.example` to `.env.local` and set:

| Variable | Value |
|---|---|
| `APP_PASSWORD_HASH` | the line printed by the previous step |
| `SESSION_SECRET` | a random 64-character string |
| `DATA_DIR` | a folder **not** synced to OneDrive |
| `EMBEDDING_PROVIDER` | `local` for on-device semantic search (free, nothing leaves the machine), `voyage` + `VOYAGE_API_KEY`, or `none` |
| `RERANKER` | `local` turns on the cross-encoder (better recall, ~3 s per search); `none` by default |
| `RERANK_TOP_N` / `RERANK_USER_BOOST` | how many hits to re-rank (default 30) / user-turn bonus (default 0; 3 was measured) |
| `MEMORY_MAX_HITS` | Optional positive integer cap on ranked message hits in AI answers and document overviews (unset or invalid uses the default). Try `5` for small local models. [Precision-limited packing](https://github.com/Deepanjal-s/memory-recall-bench/blob/5410857e0ffb6b8ec7f18e75bc2a990fdcc6d0e0/results/README.md#precision-limited-packing-fewer-better-hits-answer-better-all-479-kaggle-gpu) |
| `TRACING` | `local` shows how each answer was found on the Traces page, `otlp` also sends it to an OpenTelemetry collector; `none` by default |
| `AI_PROVIDER` | `none` (default), `gemini` + `GEMINI_API_KEY`, or `anthropic` + `ANTHROPIC_API_KEY` |

`local` embeddings and the re-ranker need the optional package `@huggingface/transformers`. The embedding dimension is
fixed when the database is created, so changing provider later needs a fresh `DATA_DIR`.

```bash
npm run build && npm run start
```

Open http://localhost:3000, sign in, and drop a ChatGPT export ZIP into Downloads (or upload it on **Import & sync**).
Large exports: stop the app, then `npm run import -- "C:\path\to\export.zip"`. A database created before the
1,500-character units keeps its old ones until `npm run embed -- --rechunk`.

Server deployment (`docker compose up -d --build`: PostgreSQL 17 + pgvector), the browser extension, backups and
day-to-day use: [GUIDE.md](GUIDE.md) and [OPERATIONS.md](OPERATIONS.md).

## Tracing a recall

With `TRACING=local`, the Traces page (linked from Status) shows every search, question and document step by step: how
long each step took, which messages were found with what score, which sources the answer was given and cited, and the
tokens the AI call used. `TRACING=otlp` also sends the same OpenTelemetry spans to any OTLP/HTTP collector.

![Recall traces page with the steps of one question and the messages it found](docs/recall-traces.png)

Traces hold ids, scores, counts, timings and model names, never a question, message, title or error text; a test checks
what reaches the collector. Cost appears only if you set `AI_PRICE_INPUT` and `AI_PRICE_OUTPUT`, and is an upper bound because it ignores
discounts for cached input. The screenshot uses the
invented data from `scripts/make-demo-export.ts` with keyword search and no AI.

## How it's tested

CI runs `npm run typecheck` and `npm test` (more than 130 tests) on every push to `main` and every pull request. `tests/retrieval.test.ts` sends a 36-question
LongMemEval slice (6 per question type, with distractor sessions) through the real import and search, and fails if
recall at 4,000 tokens drops more than one question below the recorded level or stops beating recency (32/36 any, 28/36 all evidence;
newest-first gets 13/36 and 6/36). Full-size runs: `npx tsx scripts/bench-rankings.ts` (add `--rerank` / `--embed`)
fed to memory-recall-bench.

## Security

scrypt password hash, signed HttpOnly session cookie, login throttling, CSRF checks and strict headers; extension
tokens stored as SHA-256 hashes; an audit log; logs never contain message text; every call to an outside AI provider
is recorded and shown on the Status page. Traces are off by default and contain no text.

## Known limitations

- There is no permitted way to sync a whole Plus/Pro account automatically, so complete history comes from periodic
  official exports. The extension fills the gaps between exports.
- The extension has been tested only against a simulated ChatGPT page and depends on its layout.
- AI mode was tested live with Gemini on sample data only. The Claude provider has been tested only against a simulated model.
- Token counts in traces have been tested only against simulated AI responses, and only the Gemini ones.
- Retrieval numbers come from LongMemEval, where 94% of evidence messages are the user's own turns. Check them on your
  own history.
