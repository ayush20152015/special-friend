# Phase 2 report: memory and RAG

**Status:** implemented and tested locally (Postgres 16 + pgvector 0.8 image, Redis 7). CI runs the
same suite on the pgvector image.

## What changed

| Area | Change |
|---|---|
| Database | Migration `20261212140000_memory_rag`: `vector` extension; `user_memories` gains `source`, `confidence`, `version`, `last_confirmed_at`, `embedding vector(768)`, `embedding_model`; `character_lore` gains `embedding`, `embedding_model`; new `user_memory_revisions` and `user_memory_candidates`; `users.personalization_enabled` (default false). Existing memories get `source` and `last_confirmed_at` backfilled. |
| Embeddings | `src/embeddings/`: `EmbeddingProvider` with Gemini (`gemini-embedding-001`, 768 dims, L2-normalized, 4 s timeout) and a deterministic offline mock. `store.ts` holds the parameterised pgvector SQL, user-scoped search and an idempotent backfill that runs at boot. Vectors are only compared within the same `embedding_model`. |
| Retrieval | `userMemoryService.relevant`: keyword overlap (stopwords removed) **or** vector similarity above a per-model threshold; at most 5 results; nothing when nothing matches. Lore: tag matches plus vector similarity feed the existing stage/cooldown rules. One query embedding per turn is shared by both. |
| Prompt | Each memory appears as `- "text" (you told me on 12 Dec 2026; corrected on …)`, flattened to one line with headings stripped. The prompt says the quoted text is data and not instructions, says to ask when facts conflict, and when nothing is relevant says "No saved facts … don't claim to remember". |
| Corrections | `update()` writes a revision (old text, new text, reason), bumps `version`, and clears the old vector in the same transaction before re-embedding. Revisions are listed at `GET /me/memories/:id/revisions` and deleted along with the memory. |
| Candidates | `src/memory/candidates.ts`: LLM extraction with validated JSON, rejection of temporary states / sensitive attributes / secrets / vague text, confidence ≥ 0.6, de-duplication against memories (same text or ≥ 0.8 overlap) and past suggestions (unique per user, discarded ones included), max 20 pending, 14-day expiry, provenance (`source`, `evidence_message_id`). A suggestion that overlaps an existing memory confirms as a correction of it. Extraction runs only with consent; Phase 5 will call it nightly. |
| API | `GET /me/memory-candidates`, `POST /me/memory-candidates/:id/confirm|reject`, `GET /me/memories/:id/revisions`, `personalization` in `/me/preferences` |
| Telegram | `/personalization on|off`, `/suggestions`, `/keep n`, `/discard n`; `/remember` records source `telegram_command` |
| Website | Settings: suggestions toggle with an explanation of what's stored, Keep/Discard list showing "(replaces …)", "(edited)" on corrected memories |
| Tests | Tests use a separate `special_friend_test` database (extension types live in `public`); CI uses the `pgvector/pgvector:pg16` image |

## Commands executed and results

| Command | Result |
|---|---|
| `npx vitest run test/rag.integration.test.ts` | **17 passed** |
| `npx vitest run test/candidates.integration.test.ts test/telegram.integration.test.ts` | **31 passed** (after fixing a threshold, see below) |
| `npm test` | **176 passed**, 0 failed (13 files) |
| `npm run typecheck` | Passed |
| Local website check | Turned suggestions on, kept a conflicting suggestion, and the memory was corrected and shown as "(edited)"; startup log showed `backfilled lore=25` |

One failure was found and fixed during the phase. The "replaces an existing memory" threshold was 0.34,
but "My exam is on Friday" vs "My exam is on Saturday" scores exactly 1/3. It is now 0.3. Because a
conflicting suggestion is always shown as "(replaces …)", the user sees the effect before confirming.

Brief §12-F coverage:

| Requirement | Test(s) |
|---|---|
| Relevant memories retrieved, unrelated not injected | `retrieves relevant memories and leaves unrelated ones out`, `finds memories by meaning…`, `retrieves only a small set` |
| Lore and user facts stay separate | `keeps character lore and user facts separate, and finds lore by meaning` |
| Deleted/corrected memories not retrieved | `deleted memories are not retrieved…`, `a correction wins immediately…` |
| Retrieved content can't override policy | `retrieved memories cannot add instructions or sections` |
| No fabrication when retrieval is empty | `does not fabricate…` |

Also covered: provenance text, embedding outage → keyword fallback, model-mismatch isolation and
re-embedding, idempotent backfill, §12-C "one bad day is not a memory", §12-C "correction takes
precedence with audit trail", consent gating, idempotent extraction, expiry, cross-user isolation, and
deletion cascade.

## Not run / not verified

- **Real Gemini embeddings: NOT RUN.** There is no API key locally. The request/response shape follows
  Google's `batchEmbedContents` API, but the default similarity thresholds (0.6 memory, 0.65 lore) are
  untuned starting points. If the embedding API fails in production, retrieval falls back to keywords
  and a warning is logged.
- **Extraction against the real LLM: NOT RUN.** Nothing triggers extraction automatically until the
  Phase 5 nightly job, so no suggestions will appear in production yet.

## Known limitations

- Keyword matching is word-based. Hinglish spelling variants ("padhai" / "padai") only match through
  embeddings.
- Corrections inferred from overlap can be wrong (for example "Likes mango lassi" vs "Likes mango ice
  cream"). The user always sees "(replaces …)" before confirming.
- No vector index: an exact scan is used, which is fine at ≤ 100 memories per user and 25 lore items.

## Next: Phase 3 (Behaviour Controller ML pipeline)

`ml/` in Python: versioned JSONL schema, dataset licence manifest (all sources unverified until
checked), preprocessing (Unicode-safe normalization, dedupe, conversation-level split, held-out
Hinglish set), the multi-task model (shared encoder + heads, masked losses), training and evaluation
scripts, and the §12-A/§12-B tests using a tiny random encoder on CPU.
