# Phase 5 report: Nightly personalization job

**Status:** implemented and tested. **Not active in production until the secret is set.** Add
`PERSONALIZATION_JOB_SECRET` (32+ random characters) both as a Render env var on `special-friend-api` and
as a GitHub repository secret with the same value. Until then the endpoint is off and the workflow fails
with "PERSONALIZATION_JOB_SECRET is not set".

## Schedule

The schedule is `.github/workflows/nightly-personalization.yml`, cron `30 18 * * *`. 18:30 UTC is 00:00
Asia/Kolkata on the next calendar day, so a run that starts at 18:30 UTC on 12 Dec belongs to IST date
2026-12-13. The workflow also has `workflow_dispatch` with an optional `date`.

The workflow:
1. wakes the free Render instance;
2. POSTs `/internal/personalization/run` with the bearer secret;
3. polls `/internal/personalization/runs/latest` until the run finishes.

It logs only status and counts. GitHub's cron is best-effort and can run late; that's harmless because runs
are idempotent per date.

## Job (`apps/server/src/personalization/job.ts`)

1. **Claim.** In one transaction:
   - take `pg_try_advisory_xact_lock`;
   - refuse if another run has been `running` for less than an hour;
   - skip if this IST date already succeeded (`idempotency_key = nightly:<date>`);
   - otherwise create the run, or re-arm a failed one (`attempt` +1).
2. **Window.** Messages in (last successful `watermark_to`, start of this run]. A failed run leaves the
   watermark alone, so the next run re-reads the same window. Candidate dedupe makes that safe.
3. **Per user, with consent.** Only users with `personalizationEnabled` and new messages in the window.
   - Calls `candidates.extractForUser(userId, llm, {since, until})` from Phase 2.
   - It only **proposes** candidates: temporary moods, sensitive and low-confidence items are filtered, and
     nothing is promoted without the user.
   - Transient errors (retryable LLM errors, timeouts, resets) are retried twice with exponential backoff.
4. **Feedback.** Feedback events in the window are counted. Feedback already changed the profile when the
   user gave it. The job never overwrites user-confirmed profile fields.
5. **Embeddings.** Backfills missing vectors for lore and memories.
6. **Cache.** Deletes the Redis `profile_cache` and `behaviour` keys for every user it touched.
7. **Report.** Writes status, duration, counts and an error summary (error kinds such as
   `llm_timeout x1`, never messages) to `personalization_runs`. The log line has the same data.

Source conversations are never deleted.

## Migration

`20261212180000_personalization_runs` adds one new table. Nothing existing changes.

## Tests (§12-E, §12-G4)

`npm test -w @sf/server`: all passing. New tests are in `test/personalization.integration.test.ts` (11):

- the IST and UTC conversion;
- no eligible data gives a successful no-op with no LLM call;
- only records after the watermark are read, across three nights;
- running twice for a date is a no-op;
- **G4:** the profile version and the candidates are unchanged, and nothing is promoted;
- re-extracting a window creates no duplicates;
- the advisory lock and a recent running run both block a second run;
- transient errors are retried;
- a lasting failure gives `failed`, the watermark is kept, and the retry has `attempt: 2`;
- success invalidates Redis (real Redis);
- the run table contains no message content;
- the endpoint needs the bearer secret, and both its run response and status endpoint work.

**NOT RUN:**
- the GitHub workflow itself (it needs the secret);
- a run against real Gemini.

## Limitations

- Feedback is counted, not turned into new profile suggestions. Its effect already happened when the user
  gave it, and the brief forbids overriding confirmed fields.
- Users are processed one after another, which is fine at the current scale.
- A run that crashes mid-way stays `running` until it is an hour old; after that a new run may start.
