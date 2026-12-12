# Remaining development: v2 brief Phases 4–6

Saved 2026-12-12, when work was paused partway through Phase 4. Phases 0–3 are merged into `main` and
deployed (PRs #9, #10, #11). Reports: `docs/reports/phase-1.md` to `phase-3.md`. Brief:
`The_Special_Friend_Claude_Implementation_Prompt.pdf` (Downloads).

Workflow the user wants:
- Implement each phase fully without asking questions.
- Run the tests and report honestly, labelling anything not run as NOT RUN.
- Write `docs/reports/phase-N.md`.
- Open a PR into `main`, wait for CI (`test` and `ml` jobs), merge with `gh pr merge N --merge`.
- Verify the Render deploys and live `/health`.
- Then ask whether to start the next phase.

---

## Phase 4: Integration (DONE: PR #17 merged and deployed 2026-12-12; see docs/reports/phase-4.md. Left over: ml/scripts/serve.py not written)

### Already written (uncommitted)

**Database.** `apps/server/prisma/schema.prisma` plus migration `20261212160000_behaviour_profile`, already applied to the local dev DB and with `prisma generate` run:
- `messages.behaviour` (JSONB): the signals used for each reply, stored after policy.
- `user_behavior_profiles`: `user_id` (primary key), `version`, `preferences` (JSON), `evidence` (JSON).
- `profile_change_logs`: field, old value, new value, source, reason, profile version.
- `user_feedback_events`: `kind`, optional `message_id`.
- All three tables cascade on user delete.

**Shared contract** (`packages/shared/src/index.ts`):
- Label arrays: `EMOTIONS`, `USER_INTENTS`, `RESPONSE_INTENTS`, `URGENCY`, `STYLE_SCORES`.
- `BehaviourSignals`: a zod mirror of `ml/schemas/behaviour_output.v1.json`.
- `BehaviourPreferences`: language auto|english|hinglish|hindi, responseLength short|medium|long, humour 0–1, romance off|subtle|normal.
- `BehaviourProfile` (with evidence), `UpdateBehaviourProfileRequest`, `FEEDBACK_KINDS`, `FeedbackRequest`.

**Rules controller** (`apps/server/src/behaviour/rules.ts`):
- `behaviour-rules-v1`: keyword detectors in English, Hinglish and Hindi.
- `detectSafety()` returns space, crisis, angerAtHer, anger and distress.
- `rulesController()` returns the full contract. Confidence is 0.8 for a strong match, 0.6 for the default, and 0.35 when signals conflict.

**Policy** (`apps/server/src/behaviour/policy.ts`). `applyPolicy()` runs after any prediction, in this order:
1. Low-confidence fallback (threshold 0.5).
2. Humour-preference scaling.
3. Crisis: comfort intent and a helpline note.
4. Requested space: no questions, teasing or romance.
5. Distress.
6. Anger, and anger at her: apologise, no retaliation.
7. Stage romance cap [0, .15, .35, .7, 1], with paused meaning 0.
8. The romance preference.
9. Romantic intent only at stage 3 or above.

It returns `{signals, applied, constraints}`. Safety detections come from the rules on the raw message, because the ML model missed "akela chhod do".

**Controller interface** (`apps/server/src/behaviour/controller.ts`):
- `BehaviourController` interface, with `rulesBehaviour()` and `remoteBehaviour(url)`.
- `remoteBehaviour` POSTs `/predict` with a 1.5 s timeout and zod validation, and falls back to the rules on any failure.
- `createBehaviourController(env)`.

**Profile service** (`apps/server/src/behaviour/profile.ts`). `behaviourProfileService(prisma, cache, clock)`:
- `get`: cached under `user:{id}:behaviour` with `{v, userId}` checks.
- `update`: a transaction that bumps the version, sets per-field evidence (userConfirmed true) and writes change logs, then deletes the cache entry. Unchanged values are a no-op.
- `feedback`: checks message ownership, records the event, and maps a kind to a patch: too_long/too_short change length, less/more_playful change humour by 0.2, less/more_romantic step romance. Thumbs are only recorded.
- `changes`.

TypeScript compiled cleanly after these files. No tests have been written for them yet.

### Still to do in Phase 4

1. **`chat/context.ts`:**
   - Add deps `behaviour: BehaviourController` and `profiles: BehaviourProfileService`, and an arg `context` (recent turns).
   - For user turns, call `behaviour.predict`, then `applyPolicy({signals, safety: detectSafety(message), stage, paused, preferences})`.
   - Override the tone from the policy: crisis or distress → `concerned`; space → `gentle`; anger at her → `gentle`; celebration → `happy`; playful_banter → `playful`. Otherwise keep `decideMood`.
   - Return `behaviour: {signals, applied, profileVersion}`.
   - Proactive messages run no controller, but still get the profile notes.
2. **`chat/prompt.ts`.** Add a `## Behaviour for this reply` section containing:
   - the primary aim, from a guide text for each response intent;
   - the guessed emotions and intents;
   - style levels (none <0.15, low <0.4, medium <0.7, high);
   - the policy constraints as "Must" bullets;
   - "style signals, not emotions; hard rules win; follow the message if it clearly says otherwise".

   Add profile notes:
   - language english/hinglish (Roman script)/hindi (Devanagari);
   - short = 1–2 sentences, long = fuller replies;
   - humour below 0.3 means less joking, above 0.7 means enjoys banter;
   - romance off means no flirting, subtle means keep it subtle.
3. **`chat/service.ts`:**
   - Add a `behaviour?` dep, defaulting to `rulesBehaviour()`, and create `profiles`. Expose both.
   - Pass the history turns into the context.
   - Store `messages.behaviour = {model_version, response_intent, confidence, fallback, applied, profile_version}`.
   - Log `[behaviour] model= intent= applied=` with no message content.
4. **`index.ts` and `lib/env.ts`:** add `BEHAVIOUR_SERVICE_URL` (optional URL) and `BEHAVIOUR_TIMEOUT_MS`, create the controller, log `behaviour=rules|remote`, and add both to `.env.example`.
5. **Routes** (`routes/me.ts`):
   - `GET /me/behaviour-profile` and `PUT /me/behaviour-profile` (`UpdateBehaviourProfileRequest`).
   - `GET /me/behaviour-profile/changes`.
   - `POST /me/feedback` (`FeedbackRequest`).
6. **Telegram** `/style`:
   - With no argument, it shows the profile.
   - Arguments: `shorter|longer|more playful|less playful|less romantic|more romantic|language <x>|romance <off|subtle|normal>`.
   - Add it to the command list and `/settings`.
7. **Website Settings:** a "Reply style" section with buttons for length, language, humour (low/medium/high = 0.2/0.5/0.8) and romance. Optionally 👍/👎 on her messages in `ChatScreen` via `/me/feedback`. Typecheck `apps/mobile`.
8. **ML serving (optional service).** `ml/scripts/serve.py`, using the stdlib `http.server`:
   - `POST /predict {context, stage}` returns the contract from `BehaviourPredictor.from_artifact(artifacts/behaviour-v0-baseline-muril)`;
   - `GET /health`;
   - plus a small Python test. It isn't deployed: MuRIL doesn't fit the 512 MB free instance.
9. **Tests** (`apps/server/test/behaviour.*.test.ts`):
   - **Contract sync:** a test that reads `ml/schemas/behaviour_output.v1.json` and asserts its enums equal the shared arrays.
   - **Unit tests:** rules and policy (each rule, and the order of caps).
   - **§12-C scenarios through the API with `FakeProvider`, checking the prompt section and the stored `messages.behaviour`:**
     - failed interview: high empathy, low teasing and playfulness, a supportive intent;
     - big achievement: celebration with expressiveness;
     - asking for space, including "mujhe kuch din akela chhod do please": no questions, romance and teasing 0;
     - banter invitation: higher playfulness;
     - anger at her: apologise, no teasing;
     - advice request: give_advice;
     - one bad day: no memory or candidate created (partly covered by Phase 2 tests);
     - correcting a stored preference: covered by Phase 2, so reference it.
   - **§12-G:**
     - G1 Hinglish message: behaviour, RAG and prompt are all assembled.
     - G2 follow-up: the confirmed preference is retrieved.
     - G3 profile update: the next request uses the new profile version, not stale Redis. Use the real Redis test cache and seed a stale entry first.
     - G4 nightly job: NOT RUN until Phase 5.
     - G5 Redis down: messages still persist.
     - G6 low confidence: a remote mock returning confidence 0.2 gives the conservative fallback.
   - **Remote client:** a valid output is used but still goes through policy; bad output and timeouts fall back to the rules.
   - **Profile:** versioning, change log, cache invalidation, cross-user 404 on feedback, account deletion cascades.
   - Fix existing tests whose prompt text changed (the tone section).
10. **Wrap-up:** `docs/reports/phase-4.md`, README (Behaviour section, API table, `/style`), `docs/implementation-plan.md` status. Then commit, PR, CI, merge, check the deploy (the migration adds tables only) and live `/health`.

---

## Phase 5: Nightly personalization job (DONE: PR #18 merged 2026-12-12; needs PERSONALIZATION_JOB_SECRET in Render + GitHub to go live)

- **Tables:** `personalization_runs` (id, run_date (IST date), idempotency_key unique, status running|succeeded|failed, started/finished, duration, counts JSON, error summary with no message content, watermark_from/to) and a watermark, either the last successful run's `watermark_to` or a `job_state` row.
- **Endpoint:** `POST /internal/personalization/run`, authenticated with a bearer `PERSONALIZATION_JOB_SECRET` (a Render env var and a GitHub repository secret, entered by the user, never by Claude). Optional `date` parameter.
- **Worker:** `src/personalization/job.ts`:
  1. Take a Postgres advisory lock (`pg_try_advisory_lock`) so runs can't overlap.
  2. Make it idempotent per IST date.
  3. Select users with `personalizationEnabled` who have messages after the watermark.
  4. Per user, call `candidates.extractForUser(userId, llm, {since})` from Phase 2, which dedupes and never promotes.
  5. Derive profile suggestions from feedback events. Never overwrite user-confirmed fields: only queue or record evidence.
  6. Re-embed memories (`vectorStore.backfill`).
  7. Run consistency checks.
  8. Invalidate the Redis profile and behaviour keys.
  9. Write the run report.
  10. Advance the watermark only on success.

  Retry transient errors with backoff and report failure in the end. Never delete source conversations.
- **GitHub Action:** `.github/workflows/nightly-personalization.yml`, cron `30 18 * * *` (18:30 UTC = 00:00 IST), plus `workflow_dispatch`. It curls the endpoint with the secret, and must not log content.
- **Tests (§12-E):**
  - only records after the watermark are selected;
  - running twice creates no duplicates;
  - the lock prevents overlap;
  - a failed run doesn't advance the watermark;
  - transient errors are retried, then reported as a failure;
  - midnight IST maps to 18:30 UTC of the previous day;
  - no eligible data gives a successful no-op;
  - uncertain or contradictory candidates aren't promoted;
  - success invalidates Redis;
  - run metadata contains no private content.

  Also §12-G4: running twice leaves the profile unchanged.
- Report: `docs/reports/phase-5.md`.

## Phase 6: Hardening (DONE 2026-12-12: see docs/reports/phase-6.md and final-report.md)

- **Monitoring:** structured logs with metadata only; `/health` details (db, cache, embeddings, behaviour service, last nightly run status); counters (LLM latency and errors, fallback rate, policy rules applied).
- **Privacy controls:**
  - export my data (`GET /me/export`: messages, memories, revisions, candidates, profile, feedback);
  - deletion audit, plus a test that every new table cascades;
  - retention settings (for example, prune feedback events or behaviour JSON after N days);
  - consent screens.
- **Failure recovery:** LLM, embedding, Redis and behaviour-service outages all degrade gracefully (tests exist; add any gaps); idempotent retries; a migration rollback note.
- **Security:** rate limits review, secret handling, dependency audit (`npm audit`, `pip-audit`), headers, JWT expiry and refresh review.
- **Documents:**
  - `docs/security-privacy-checklist.md`.
  - `docs/runbook.md`: deploy, rollback, rotating secrets, nightly job failures, the free Postgres expiring around 2027-01-11, Redis sync.
  - The brief §15 final report: architecture, migrations, Redis key/TTL design, datasets and licences, controller architecture and artifact location, training metrics and limitations, the schedule's timezone conversion, test commands and counts, tests not run, risks and next steps.

## Open items carried from earlier phases

- **Seed labels need human review:** `label_provenance: llm_proposed` keeps the ML model research-only until a person reviews them.
- **Real Gemini runs are untested:** embedding thresholds (memory 0.6, lore 0.65) and suggestion extraction haven't run with a real key. Run `npm run eval -w @sf/server` with `GEMINI_API_KEY`.
- **External datasets:** PersonaChat, BST and SODA licences are unverified, and importers aren't written.
- **Encoder fine-tuning:** `unfreeze_top_layers > 0` needs a GPU.
- **Hosting limits:** the free Render Postgres expires around 2027-01-11, and MuRIL can't be served on the free plan.
