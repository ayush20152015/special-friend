# Phase 1 report: persistence and cache

**Status:** implemented and tested locally (Postgres 16 + Redis 7 in Docker). CI runs the same suite.

## What changed

| File | Change |
|---|---|
| `apps/server/src/cache/keys.ts` | Prefixed, user-scoped key builders (brief §8 key patterns) |
| `apps/server/src/cache/cache.ts` | `Cache` interface; `redisCache` (ioredis) and `noCache`; fail-fast, every error degrades to a miss; Lua scripts for an atomic append and a compare-and-set fill |
| `apps/server/src/chat/service.ts` | `saveMessage`: Postgres insert, then cache append. `history`: Redis when warm, otherwise Postgres, then refill |
| `apps/server/src/proactive/preferences.ts` | Versioned, user-checked preferences cache; invalidated after every update |
| `apps/server/src/auth/service.ts`, `src/telegram/bot.ts` | Account deletion also deletes the user's cache keys |
| `apps/server/src/routes/health.ts`, `packages/shared` | `/health` reports `cache: ok \| down \| disabled`; Redis never fails health |
| `apps/server/src/lib/env.ts`, `.env.example` | `REDIS_URL`, `REDIS_KEY_PREFIX`, `CACHE_*` TTLs and limits |
| `docker-compose.yml`, `package.json` | Local Redis 7 (no persistence, 64 MB, LRU); `npm run db:up` starts it |
| `render.yaml` | Free Key Value instance `special-friend-cache` (private network only); `REDIS_URL` wired to the API |
| `.github/workflows/test.yml` | CI: typecheck + full test suite with Postgres and Redis service containers |
| `docs/implementation-plan.md` | Phase 0 audit, conflicts, phase plan, Redis key/TTL design |

**Migrations:** none. Phase 1 adds no tables.

## Design notes

- **Write order:** every message is committed to Postgres first, then appended to Redis. If Redis fails,
  only the cache misses.
- **Stale refill protection:** a reader takes the list's write version before loading Postgres. The
  refill script only writes if the version is unchanged, and every append bumps it. So a slow reader
  can't overwrite the cache with a snapshot that's missing a newer message.
- **Read safety:** cached entries carry the message id and conversation id. On read they are filtered
  to the requested conversation, deduplicated by id and sorted by time.
- **Outage behaviour:** ioredis runs with no offline queue, no per-request retries, a 2 s connect timeout
  and a 500 ms command timeout. While Redis is down, cache calls return immediately and the API reads
  Postgres. It reconnects in the background, and state changes are logged once without keys or values.
- **Bounded memory:** the recent list is trimmed to `CACHE_RECENT_MAX` (50), every key has a TTL, and
  the local and Render instances use LRU eviction.

## Commands executed and results

| Command | Result |
|---|---|
| `npx vitest run test/cache.integration.test.ts` | **15 passed**, 0 failed |
| `npm test` (all server tests) | **144 passed**, 0 failed (11 files) |
| `npm run typecheck` | Passed (server, mobile, shared) |

Brief §12-D coverage:

| Requirement | Test |
|---|---|
| Messages persist in PostgreSQL even if Redis is unavailable | `Redis outage › messages persist in Postgres when Redis is unreachable from the start` |
| Recent-message cache returns chronological order | `returns messages in chronological order even if entries arrive out of order` |
| TTL expiry removes entries without deleting history | `TTL expiry removes cache entries without touching durable history` |
| Cache miss falls back to PostgreSQL and repopulates safely | `falls back to Postgres on a cache miss and repopulates safely`, `never fills the cache with a Postgres snapshot older than a concurrent write` |
| No cross-user leakage | `isolation between users` (2 tests) |
| Version changes invalidate or bypass stale cache | `profile cache invalidation` (2 tests) |
| Redis outage degrades gracefully | `degrades gracefully when Redis goes away mid-conversation` |

## Known limitations

- `chat:{user}:session`, `user:{user}:behaviour` and `response:{key}` are designed but not used yet;
  they arrive with the Behaviour Controller integration (Phase 4).
- The proactive scheduler and the history endpoint read Postgres directly. They are the source of
  truth and aren't hot paths.
- Render's free Key Value has no persistence and restarts empty. That's acceptable for a cache.

## Next: Phase 2 (memory/RAG)

pgvector (and a pgvector-enabled local image), an `EmbeddingProvider` (Gemini embeddings plus a
deterministic mock), memory provenance and confidence fields, `user_memory_candidates` with explicit
confirmation, a correction audit trail, and the §12-F retrieval tests.
