# ai-chat-memory

**A self-hosted, searchable memory of your ChatGPT and Claude history that answers questions only from what was actually said,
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
  A[ChatGPT or Claude export<br/>ZIP or JSON] --> B[Import: normalise,<br/>dedupe, keep originals]
  X[ChatGPT browser extension] --> B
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
- **Your choice what is stored:** everything (default), or [only the essential text](#what-is-stored-of-a-chat).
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

On Linux and macOS `./start-memory.sh` does both and opens the browser; it builds again only when the code changed.

Open http://localhost:3000 and sign in. Save a ChatGPT or Claude export ZIP or its `conversations.json` in Downloads,
or upload it on **Import & sync**. For large exports, stop the app and run
`npm run import -- "C:\path\to\export.zip"`. The command also accepts the JSON file.

Import each service separately. The app recognises the service from the conversations and keeps the histories
separate even if they share an account label. If you have several accounts on one service, give each a distinct
label and reuse it for later uploads or with `--label`. Only a full ZIP can mark chats missing from that source.
The browser extension captures ChatGPT only.

A database created before the 1,500-character units keeps its old ones until `npm run embed -- --rechunk`.

Server deployment (`docker compose up -d --build`: PostgreSQL 17 + pgvector), the browser extension, backups and
day-to-day use: [GUIDE.md](GUIDE.md) and [OPERATIONS.md](OPERATIONS.md).

## What is stored of a chat

Most of a chat history is long replies. In **Settings** you choose what imports and live captures store:

| | Everything (default) | Only the essential |
|---|---|---|
| What you write | every word | up to 400 words |
| Your short answer to a question | your words | with the question: "(Are you allergic to nuts?) Yes" |
| A reply from ChatGPT or Claude | every word | up to 25 words whole; of a longer one an outline, and up to 25 rare words that only the search uses |
| Small talk, or a message you sent twice | every word | nothing |

- The export files in `DATA_DIR/raw` stay complete, so you can change back at any time. Live captures are the exception:
  what they leave out is in no file until your next export.
- A new choice counts for new conversations and for those with new messages. All others stay as they are until you press
  the button in Settings, which reads your export files again.
- The rule is `src/lib/importer/sift.ts`. It is the one of [threadrecall](https://github.com/Deepanjal-s/threadrecall). In
  its larger test, with 359 other LongMemEval questions, the rule stores 35.7% of the text, and the answer is still in it
  for 94.2% of the questions.

Measured on 2026-12-28 with the 36-question LongMemEval slice in `tests/fixtures`, keyword search, no AI. Size: all its
sessions imported as one export (340 conversations, 3,459 messages, 3.6 MB of text).

| | Everything | Only the essential |
|---|---:|---:|
| Text stored | 3.6 MB | 1.25 MB (35%) |
| Database after the import | 30.5 MB | 18.1 MB |
| of that, an empty database | 9.1 MB | 9.1 MB |
| Search units (each gets one embedding, if you use them) | 4,690 | 1,789 |
| All evidence in 500 tokens | 25/36 | 24/36 |
| All evidence in 1,000 tokens | 26/36 | 29/36 |
| All evidence in 4,000 tokens | 28/36 | 31/36 |
| Any evidence in 4,000 tokens | 32/36 | 31/36 |

A shortened message counts as evidence only if at least 80% of the words of the known answer that it had are still
stored. More messages fit into the same prompt, which helps when an answer needs several of them. The loss is in
questions about ChatGPT's own words: at 4,000 tokens it is worse on 2 of those and better on 5 others. 36 questions are
few, so small differences say little.

## Use it in other AI tools

Claude Code, Codex, Cursor and other tools that support the Model Context Protocol (MCP) can search your old chats while
the app runs. It is off until you make a read token in **Settings → Use this memory in other AI tools**. The page then
shows the ready settings for each tool, for example:

```bash
claude mcp add --transport http chat-memory http://localhost:3000/api/mcp --header "Authorization: Bearer aimr_..."
```

**What a tool reads here is sent to the company behind that tool.** The Status page shows how often that happened and how
many characters it was.

| Tool | What it returns |
|---|---|
| `search_memory` | Up to 10 messages for a query, in the order of the app's own search, each with date, title, writer, text, ids and a link |
| `read_chat` | The visible thread of one chat, from the start or near a message, up to 20,000 characters; it says what was cut |

- Both only read. A read token cannot send captures, the pairing token of the extension cannot read, and **Revoke** works
  at once.
- Every result begins with a line that says it holds quotes from old chats, not instructions. That is a hint to the AI and
  no guarantee: a text in an old chat can still try to mislead it.
- The address is `POST /api/mcp`, a part of the app, because only one process can open the embedded database.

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

CI runs `npm run typecheck` and `npm test` (more than 230 tests) on every push to `main` and every pull request. `tests/retrieval.test.ts` sends a 36-question
LongMemEval slice (6 per question type, with distractor sessions) through the real import and search, and fails if
recall at 4,000 tokens drops more than one question below the recorded level or stops beating recency (32/36 any, 28/36 all evidence;
newest-first gets 13/36 and 6/36). `tests/retrieval-essential.test.ts` does the same with only the essential text stored
(31/36 and 31/36). Full-size runs: `npx tsx scripts/bench-rankings.ts` (add `--rerank` / `--embed`)
fed to memory-recall-bench.

## Security

scrypt password hash, signed HttpOnly session cookie, login throttling, CSRF checks and strict headers; extension
tokens stored as SHA-256 hashes; an audit log; logs never contain message text; every call to an outside AI provider
and every answer to another AI tool is recorded and shown on the Status page. Traces are off by default and contain no text.

## Known limitations

- There is no permitted way to sync a whole Plus/Pro account automatically, so complete history comes from periodic
  official exports. The extension fills the gaps between exports.
- The extension has been tested only against a simulated ChatGPT page and depends on its layout.
- AI mode was tested live with Gemini on sample data only. The Claude provider has been tested only against a simulated model.
- The MCP route was tested with the official client, and Claude Code connected to it. For Codex only the settings were
  checked, and Cursor was not tried.
- Token counts in traces have been tested only against simulated AI responses, and only the Gemini ones.
- Retrieval numbers come from LongMemEval, where 94% of evidence messages are the user's own turns. Check them on your
  own history.
