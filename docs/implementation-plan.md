# Implementation plan: Behaviour Controller, RAG, Redis and nightly personalization

This responds to *The Special Friend — Claude Code Implementation Brief* (the "v2 brief"). Phase 0 (this
document) audits the repository and plans the work. Each later phase ends with a short report in
[`docs/reports/`](reports/).

## 1. What already exists (audit, 12 Dec 2026)

| Area | Status | Where |
|---|---|---|
| Monorepo | npm workspaces: `apps/server` (Express + Prisma + PostgreSQL, TypeScript via tsx), `apps/mobile` (Expo SDK 58, also exported as the website), `packages/shared` (zod contracts) | root `package.json` |
| Hosting | Render Blueprint: free web service (API), static site (web), free Postgres | `render.yaml` |
| Auth | Email/password with bcrypt + JWT; Telegram users linked by `telegram_id`; per-user authorization on every route | `src/auth`, `src/routes` |
| Channels | Website and Telegram bot share one `chatService` | `src/chat/service.ts`, `src/telegram` |
| LLM | Provider abstraction (mock + Gemini), retries, timeouts, metadata-only logging | `src/llm` |
| Character | Profile + 26-fact lore canon with stage/sensitivity gating, hybrid reveal (relevance + rare cooled-down randomness), reveal history | `src/character`, `src/lore` |
| Memory | Three separate domains: lore (`character_lore`), user facts (`user_memories`, explicit-only, secrets refused, review/correct/delete), relationship events + LLM summaries | `src/memory` |
| Relationship | 4 stages, daily-capped meaningful/personal signals + minimum days, comfort pause, slow down/pause/reset with logged reasons | `src/relationship` |
| Behaviour (current) | **Rule-based**: keyword signals (distress, achievement, affection, apology, comfort-stop) → mood/tone hint with reason | `src/relationship/signals.ts`, `mood.ts` |
| Proactive | Good morning / good night / check-ins on Telegram: timezone, quiet hours, cap, max 2 unanswered, idempotency keys | `src/proactive` |
| Scheduling | In-process 60 s tick; GitHub Action pings `/health` every 10 min to keep the free instance awake | `.github/workflows/wake-scheduler.yml` |
| Tests | Vitest, 129 tests: unit + integration against a real Postgres `test` schema, mocked LLM | `apps/server/test` |
| Evals | 18 live-LLM behaviour scenarios (`npm run eval -w @sf/server`) | `apps/server/eval` |

**Not present:** Redis, pgvector/embeddings, Python/ML code, datasets, a trained Behaviour Controller,
memory *candidates* (inferred facts awaiting confirmation), user behaviour profiles, feedback events,
nightly personalization, model version tracking, personalization consent.

## 2. Conflicts and decisions

1. **Serving the Behaviour Controller.** XLM-R Base (~280M parameters) and MuRIL (~240M) need roughly
   1 GB of RAM in fp32. Render's free instance has 512 MB and a shared CPU, so the trained model cannot
   run inside the current API. **Decision:** define the controller's output contract (section 5 of the
   brief) in TypeScript now, ship a rule-based implementation of that contract (`behaviour-rules-v1`,
   evolved from today's signals and mood code), and serve the trained model later as a separate
   inference service (for example a quantized ONNX model on a paid instance or a hosted endpoint) behind
   the same interface. Hard policy constraints (distress, anger, boundaries → no teasing or romance)
   are applied after *either* implementation.
2. **Training compute.** There is no GPU and no PyTorch on the dev machine. The ML pipeline (Phase 3)
   lives in `ml/` (Python, PyTorch, Transformers). Its automated tests use a tiny randomly initialised
   encoder so they run on CPU in seconds without downloading weights. Real training runs on a GPU
   notebook (Colab/Kaggle) or a rented GPU.
3. **Datasets and licences.** PersonaChat, Blended Skill Talk and SODA are listed in a licence manifest
   with origin, version, licence, attribution and commercial-use status. Every source starts as
   **unverified** and is blocked from commercial training until a person checks the original dataset
   card. I will not assume licence terms.
4. **Labels.** Romance, teasing, diversity and empathy intensity are not in those datasets. They need
   LLM-proposed labels plus human review, and a held-out Hinglish evaluation set written or collected by
   people. Until that exists, any metrics are for a pipeline smoke test, not model quality.
5. **Nightly job language and trigger.** The brief's sample is Python with `DATABASE_URL` stored as a
   GitHub secret. The rest of the backend is TypeScript and already has Prisma, memory, LLM and
   validation code. **Decision:** write the nightly worker in TypeScript inside `apps/server`. A GitHub
   Action at `30 18 * * *` (00:00 IST) calls an authenticated internal endpoint, so the database
   credentials never leave Render. A Postgres advisory lock prevents overlapping runs. The Python
   pipeline is used only for offline model training.
6. **Redis.** Render's free Key Value instance (Valkey/Redis-compatible, 25 MB, no persistence,
   private network only) fits the brief's cache/session role. Redis is optional: without `REDIS_URL`, or
   when it's unreachable, everything falls back to Postgres.
7. **pgvector.** Render Postgres supports the `vector` extension. Embeddings will come from the LLM
   provider's embedding endpoint behind an `EmbeddingProvider` abstraction, with a deterministic mock
   for tests. The local Docker image switches to `pgvector/pgvector:pg16`.
8. **Memory candidates and consent.** Today only explicitly requested memories are stored. The brief
   adds extraction of *candidates*. These go to `user_memory_candidates` and are never promoted
   silently: the user confirms them, or they expire. Extraction from conversations only runs for users
   who opted in to personalization (new consent setting, off by default).
9. **Free Postgres expiry.** Render's free database expires 30 days after creation (around 11 Jan 2027).
   It needs a paid plan, or a re-create plus restore, before then.

## 3. Phases

| Phase | Deliverable | Exit criteria |
|---|---|---|
| 0. Audit | This document | Written before code changes |
| 1. Persistence/cache | Redis cache layer (recent messages, profile cache), Postgres-first writes, graceful fallback, key/TTL design, Render Key Value | Brief §12-D tests pass |
| 2. Memory/RAG | pgvector + embeddings for user memories and lore; memory provenance (source, confidence, timestamps); `user_memory_candidates`; correction audit trail | Brief §12-F tests pass |
| 3. Behaviour Controller (ML) | `ml/`: JSONL schema, licence manifest, preprocessing (dedupe, conversation-level split), multi-task model, masked losses, training/eval scripts, baseline checkpoint report | Brief §12-A and §12-B tests pass |
| 4. Integration | `BehaviourController` contract in TS, rules implementation, post-prediction policy, low-confidence fallback, behaviour profile in prompt, feedback events | Brief §12-C and §12-G tests pass (mocked LLM) |
| 5. Nightly job | Idempotent personalization worker (watermark, advisory lock, retries, run reports, cache invalidation) + GitHub Action at 18:30 UTC | Brief §12-E tests pass |
| 6. Hardening | Personalization consent, data export, retention, deletion propagation across Postgres/Redis/vectors, runbook | Privacy checklist and runbook |

## 4. Redis key and TTL design

All keys are prefixed with `REDIS_KEY_PREFIX` (default `sf:`) and scoped by the authenticated user id.
TTLs are configurable through environment variables.

| Key | Type | Purpose | TTL (env, default) | Phase |
|---|---|---|---|---|
| `chat:{user_id}:recent` | list of JSON messages, trimmed to `CACHE_RECENT_MAX` (50) | Recent turns for prompt context | `CACHE_RECENT_TTL_S`, 24 h | 1 |
| `chat:{user_id}:recent:v` | counter | Write version; stops a stale Postgres snapshot overwriting newer writes | same as above | 1 |
| `chat:{user_id}:session` | hash | Temporary session state | `CACHE_SESSION_TTL_S`, 2 h | 4 |
| `user:{user_id}:profile_cache` | JSON string with schema version | Cached preferences / behaviour profile | `CACHE_PROFILE_TTL_S`, 1 h | 1 (preferences), 4 (profile) |
| `user:{user_id}:behaviour` | JSON string with model + profile version | Cached behaviour vector | `CACHE_BEHAVIOUR_TTL_S`, 1 h | 4 |
| `response:{cache_key}` | string | Generic, context-free responses only (never personalized) | `CACHE_RESPONSE_TTL_S`, 1 h | 4 |

Rules: every message is written to Postgres before the cache is touched. Cache entries carry the
conversation id and message id and are filtered and deduplicated on read, so a foreign or duplicate
entry can't enter a prompt. Deleting an account deletes the user's keys. Every Redis error degrades
to a Postgres read.
