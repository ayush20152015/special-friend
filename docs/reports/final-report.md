# Final report (v2 brief §15)

The Special Friend is an AI companion with one fictional character, Aanya, who speaks English, Hinglish
and Hindi. Users reach her on the website or Telegram. This report covers brief Phases 0–6. The per-phase
reports are `docs/reports/phase-1.md` to `phase-6.md`.

## 1. Architecture

**Clients**
- Website (Expo web) → REST with a JWT.
- Telegram → webhook (with a secret), watchdog and keep-awake.

**API** (`apps/server`: Express, Prisma 5, TypeScript)
- `auth`, `conversations`, `/me/*` (memories, candidates, preferences, behaviour profile, feedback,
  export, relationship).
- **Chat service: what happens to each message**
  1. Postgres write (source of truth), then the Redis recent-turns cache.
  2. Context assembly:
     - user memories through pgvector or keyword search, with provenance;
     - character lore through stage-gated pgvector, with recall and offer;
     - relationship stage and mood;
     - **Behaviour Controller**: rules, or the ML service, then the **safety policy** (code, not the model);
     - the user's reply-style profile (versioned and cached).
  3. LLM call: Gemini with retry and quota fallback models; mock for tests.
  4. Stores the reply with its behaviour labels, then schedules a summary in the background.
- Proactive scheduler: good morning, good night and check-ins on Telegram, with quiet hours and caps.
- Nightly personalization: `/internal/personalization/run`, triggered by a GitHub Action at 00:00 IST.
- Monitoring: `/health` (db, cache, telegram, components) and `/internal/metrics`.

**ML** (`ml/`): Python, offline research pipeline.
- Dataset schema, licence manifest and preprocessing.
- Multi-task controller: encoder, pooling, standardisation, heads.
- Training, evaluation and calibration, plus a baseline artifact.

**Data**
- Postgres with pgvector.
- Redis (Render Key Value) as a cache only; everything works without it.

## 2. Database migrations (all additive)
| Migration | Adds |
|---|---|
| `20261212041137_init` | users, characters, conversations, messages, memories, lore, … |
| `20261212110000_user_email_password` | email + bcrypt password |
| `20261212120000_user_telegram_id` | Telegram identity |
| `20261212130000_companion_engine` | relationship state/events, lore reveals, scheduled messages |
| `20261212140000_memory_rag` | pgvector embeddings, memory provenance and revisions, memory candidates, personalization consent |
| `20261212160000_behaviour_profile` | `messages.behaviour`, behaviour profile, profile change log, feedback events |
| `20261212180000_personalization_runs` | nightly run reports and watermarks |

## 3. Redis keys and TTLs (prefix `sf:`)
| Key | Holds | TTL | Invalidation |
|---|---|---|---|
| `chat:{user}:recent` | last 50 turns | 24 h | Appended on write; versioned with `chat:{user}:recent:v` so a stale refill can't win |
| `chat:{user}:session` | session state | 2 h | Expiry |
| `user:{user}:profile_cache` | settings, with version and user id check | 1 h | Deleted after the Postgres commit on update, and by the nightly job |
| `user:{user}:behaviour` | behaviour profile, with version and user id check | 1 h | Same as above |
| `response:{hash}` | reserved | 1 h | — |

If Redis is down or a read fails, the server goes to Postgres. Account deletion removes every key for the
user.

## 4. Datasets and licences
- Recorded in `ml/data/sources.json` and enforced by `ml/sf_behaviour/manifest.py`. Training refuses
  unlisted or unverified sources.
- **Used:** a project-written seed set (206 records in English, Hinglish and Hindi) and a separately
  written Hinglish/Hindi held-out set (62 records).
  - Their labels are **`llm_proposed`, not human-reviewed**, so every checkpoint is research-only.
- **Not used:** external datasets (PersonaChat, BST, SODA). Their licences are unverified and no importers
  are written.
- **Encoders:** XLM-R and MuRIL, both licence-checked in the manifest.

## 5. Behaviour Controller

**Contract:** `ml/schemas/behaviour_output.v1.json`, mirrored by the zod `BehaviourSignals`. A test keeps
the two in sync.

**In production:** the rules controller `behaviour-rules-v1`, with English, Hinglish and Devanagari
detectors. `BEHAVIOUR_SERVICE_URL` can point at an ML service. Its output is validated, and on a timeout
or error the server uses the rules.

**The policy (code) always runs after the controller:**
1. Low-confidence fallback.
2. Humour preference.
3. Crisis → comfort and Tele-MANAS 14416.
4. Requested space.
5. Distress.
6. Anger, and apologising when the anger is at her.
7. Romance capped by stage, pause and preference.

**ML model:** a multi-task head on a frozen encoder.
- Pipeline: masked mean pooling → per-dimension standardisation → projection → heads.
- Heads: emotion (multi-label), user intent (multi-label), response intent, urgency, and 8 regression
  scores.
- Training: masked losses and temperature calibration.
- Artifacts: `ml/artifacts/behaviour-v0-baseline-{muril,xlmr}` (heads-only safetensors, with a checksum and
  label lists).

## 6. Training metrics (held-out Hinglish/Hindi, 3 seeds)
| Metric | XLM-R | MuRIL (selected) |
|---|---|---|
| Response-intent macro F1 | 0.659 ± 0.006 | **0.744 ± 0.022** |
| Emotion macro F1 | 0.239 ± 0.008 | **0.271 ± 0.038** |
| User-intent macro F1 | **0.494 ± 0.028** | 0.433 ± 0.016 |
| ECE after calibration | 0.121 ± 0.004 | **0.093 ± 0.009** |

**Limitations**
- The dataset is tiny and labelled by an LLM.
- Emotion F1 is low.
- The model missed "mujhe kuch din akela chhod do" as a request for space, which is why safety detection
  stays in rules.
- MuRIL doesn't fit Render's free 512 MB instance.

## 7. Schedule and timezone

**Nightly job**
- Cron `30 18 * * *` UTC. 18:30 UTC is 00:00 Asia/Kolkata (UTC+5:30, no daylight saving) on the next
  calendar date, and a run belongs to that IST date.
- Runs are idempotent per date and locked, and they process messages in
  (last successful watermark, start of run].
- GitHub's cron can run late; that's harmless.

**Proactive messages:** good morning and good night use each user's own IANA timezone (default
Asia/Kolkata) and quiet hours.

## 8. Tests

How to run each suite:
- **Server:** start the test database, then run the tests.
  ```bash
  npm run db:up
  ```
  ```bash
  npm test -w @sf/server
  ```
- **ML:**
  ```bash
  cd ml && python -m pytest -ra
  ```
- **Typecheck:**
  ```bash
  npm run typecheck
  ```

Results on 2026-12-12 (local, and CI with jobs `test` and `ml`):
- **Server: 232 passed** in 19 files. These cover:
  - auth, chat and companion;
  - cache (Redis outage, staleness);
  - RAG, candidates, scheduler and Telegram (including reliability);
  - LLM fallback;
  - behaviour (contract, policy, §12-C scenarios, §12-G);
  - personalization (§12-E, G4);
  - privacy (export, deletion audit, retention, CORS, metrics).
- **ML: 79 passed:** HTTP service, schema, preprocessing, losses, model, training reproducibility, calibration, artifact
  round-trip, decoding and tokenizers.
- **Typecheck:** clean across shared, server and mobile/web.

## 9. Tests not run
- Retrieval and suggestion quality with a **real Gemini key**: `npm run eval -w @sf/server` exists but was
  not run.
- The **nightly GitHub workflow end to end**: it needs `PERSONALIZATION_JOB_SECRET` in Render and GitHub.
- The **ML HTTP service** on a server: `ml/scripts/serve.py` is written and tested (15 tests, plus a local run of
  the real MuRIL model through the server client), but it isn't deployed, because it needs about 1.5 GB of RAM.
- **Fine-tuning the encoder** (`unfreeze_top_layers > 0`): no GPU.
- **Manual UI checks:** the website "Reply style" section and `/style` on the live bot were tested only by
  automated tests.

## 10. Risks
- **Free Postgres expires around 2027-01-11.** Upgrade or migrate it before then (see the runbook).
- **Gemini free quota.** Replies stop when every fallback model is out of quota; billing is the fix.
- **Labels are unreviewed,** so the ML model can't be used in production yet.
- **Dependency advisories:** zod 3 (mitigated by the body limit), expo's minimatch (build only) and
  transformers 4.x (offline only). See the security checklist.
- **JWT tokens** have no refresh or per-device revocation; they last 7 days.
- **Metrics** are in memory and reset on restart. There's no external monitoring or alerting.

## 11. Next steps
1. Have people review the seed labels, then retrain and re-benchmark. Host `ml/scripts/serve.py` on a plan
   with about 1.5 GB of RAM.
2. Set `PERSONALIZATION_JOB_SECRET` and watch the first nightly runs.
3. Upgrade Postgres before 2027-01-11, enable Gemini billing, and run the real-key evals.
4. Upgrade to zod 4, expo and transformers 5.
5. Short-lived JWTs with refresh tokens; external uptime and alerting on `/health` and `/internal/metrics`.
6. On the website, 👍/👎 on her messages through `/me/feedback` (the API exists).
