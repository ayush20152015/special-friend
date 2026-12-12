# Phase 4 report: Behaviour Controller integration

**Status:** done. Every chat reply now goes through a Behaviour Controller and a safety policy. Users
control a versioned reply-style profile.

## How a reply is shaped

1. **Controller.** `src/behaviour/controller.ts` predicts the behaviour contract
   (`behaviour-output-v1`, mirrored in `@sf/shared` as `BehaviourSignals`).
   - The default is the rules controller `behaviour-rules-v1` (`rules.ts`), with English, Hinglish and
     Devanagari detectors.
   - If `BEHAVIOUR_SERVICE_URL` is set, the server calls the ML service (`POST /predict`, 1.5 s timeout,
     zod-validated). Any error, timeout or contract violation falls back to the rules.
2. **Policy.** `policy.ts` runs on every prediction, ML or rules. Rules apply in this order:
   1. Low confidence (below 0.5) → conservative fallback.
   2. Humour preference scaling.
   3. Crisis → comfort, high urgency, Tele-MANAS 14416.
   4. Requested space → no questions, teasing or romance.
   5. Distress → no teasing.
   6. Anger → no teasing; anger at her → apologise.
   7. Romance capped by stage, paused state and the user's preference; romantic intent only from stage 3.

   Safety detections always come from the rules on the raw message. The ML baseline missed
   "mujhe kuch din akela chhod do".
3. **Prompt.** A `## Behaviour for this reply` section gives:
   - the aim and the guessed emotions and intents;
   - style levels (none, low, medium or high);
   - the policy's "Must" constraints;
   - a reminder that the hard rules win.

   Profile preferences add notes: language, length, humour and romance. Crisis, space, distress, apology,
   celebration and banter also set the mood tone.
4. **Storage.** `messages.behaviour` holds the controller, model version, response intent, confidence,
   fallback, applied rules and profile version. It never holds text. The log line `[behaviour]` carries
   labels only.

## Profile (brief §9)

- **Storage.** `user_behavior_profiles` holds the version, preferences and per-field evidence.
- **Updates** run in one transaction:
  - the version bumps only on a real change;
  - each field's evidence is `userConfirmed`;
  - rows are added to `profile_change_logs`;
  - the Redis key `user:{id}:behaviour` is deleted after the commit.
- **Reads** use Redis with version and user checks, falling back to Postgres.
- **Feedback** (`user_feedback_events`):
  - too long/short steps the length;
  - more/less playful moves humour by 0.2;
  - more/less romantic steps romance;
  - thumbs up/down are only recorded.

  Other users' messages return 404.
- **Controls:**
  - `GET`/`PUT /me/behaviour-profile`, `GET /me/behaviour-profile/changes`, `POST /me/feedback`;
  - Telegram `/style`;
  - website Settings → "Reply style".

## Migration

`20261212160000_behaviour_profile` adds `messages.behaviour` (JSONB) and three tables. All three cascade on
user delete. It doesn't change or drop existing data.

## Tests

`npm test -w @sf/server`: 17 files, 214 tests, all passing. New tests:

- **`test/behaviour.test.ts` (16):**
  - Contract sync with `ml/schemas/behaviour_output.v1.json`.
  - §12-C scenarios:
    - failed interview, achievement, banter, anger at her, advice;
    - requests for space, including the Hinglish phrase the ML model missed;
    - crisis.
  - Stage, pause and preference romance caps.
  - Low-confidence fallback.
  - Humour scaling versus safety caps.
  - Prompt text.
  - Remote controller: valid output is used; invalid output, an HTTP error and a timeout all fall back to the rules.
- **`test/behaviour.integration.test.ts` (8), through the API:**
  - G1: Hinglish message → behaviour section, tone and stored signals, with no text stored.
  - Requested space → no-questions constraint and gentle tone.
  - G6: low-confidence controller → fallback.
  - Profile versioning, no-op updates, change log, and the profile reaching the prompt.
  - Validation.
  - Feedback, including cross-user 404.
  - G3: after an update, a warm Redis entry is not served stale (real Redis).
  - Account deletion cascades.
- **`test/telegram.integration.test.ts`:** `/style` view, change and bad input.
- **Covered by earlier phases:**
  - G2: confirmed preference retrieved (Phase 2 RAG tests);
  - G5: Redis outage (Phase 1 cache tests);
  - temporary bad day not becoming a memory, and correcting a preference (Phase 2 candidate tests).
- **NOT RUN:** G4, nightly job idempotency, waits for Phase 5.

`npx tsc --noEmit` passes in `apps/mobile`. The website section was not clicked through in a browser.

## Limitations

- Production uses the rules controller. The ML baseline stays research-only: it uses LLM-proposed labels,
  and MuRIL doesn't fit Render's free 512 MB instance.
- `ml/scripts/serve.py` (the HTTP wrapper for the ML model) is **not written**. The server client and its
  contract tests are ready for it.
- The rules detectors are keyword-based. Unusual phrasing gets the default `casual_chat` at 0.6 confidence.

## Next: Phase 5

Nightly personalization job: watermark, advisory lock, idempotent runs, candidate extraction, profile
evidence from feedback, and a GitHub Action at 00:00 IST.
