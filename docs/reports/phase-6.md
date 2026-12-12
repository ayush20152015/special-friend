# Phase 6 report: Hardening

## Monitoring
- **`/health` `components`:** embedding model, behaviour controller, and the last nightly run (status,
  date, finish time). The existing db, cache and telegram fields stay.
- **`GET /internal/metrics`** (bearer `PERSONALIZATION_JOB_SECRET`), from `src/lib/metrics.ts`. Counters
  and timings hold labels only, never ids or content:
  - LLM requests, errors by kind, and latency (average and maximum);
  - behaviour predictions, intents, fallbacks, remote failures, and each policy rule applied;
  - Telegram outcomes;
  - rates: `llmErrorRate` and `behaviourFallbackRate`.

## Privacy
- **Export:** `GET /me/export` returns all user data as a JSON attachment (`special-friend-export-v1`),
  without the password hash and marked `no-store`.
- **Deletion audit:** a test reads every table with a `user_id` column from `information_schema` and checks
  that none has rows for a deleted user. New tables are covered automatically.
- **Retention:** `RETENTION_DAYS` (default 180) controls pruning in the nightly job:
  - feedback events older than that are deleted;
  - `messages.behaviour` labels older than that are cleared, while the messages themselves stay.
- **Consent:** this was already in place from Phases 2 and 4. Personalization is opt-in, memories need the
  user's confirmation, and style changes are user-confirmed and logged.

## Security
- **CORS** is limited to `CORS_ORIGINS`, set to the website in `render.yaml`. Requests without an Origin
  header (Telegram, the native app) are unaffected.
- **Dependency audits:** `npm audit --omit=dev` and `pip-audit` were run; findings and mitigations are in
  `docs/security-privacy-checklist.md`.
- **Reviewed and unchanged** (see the checklist): helmet, body limits, rate limits, JWT handling, webhook
  and job secrets.

## Failure recovery
The behaviour for LLM quota, Redis, embeddings, behaviour-service, Telegram network and nightly-job failures
is documented in the checklist and `docs/runbook.md`, and covered by tests from earlier phases and this one.

## Documents
- `docs/security-privacy-checklist.md`
- `docs/runbook.md`
- `docs/reports/final-report.md` (brief §15)

## Tests
- **Server:** 232 passed. This phase adds 7 in `test/privacy.integration.test.ts`: export, export needs a
  login, deletion audit, retention, metrics without content, metrics auth plus health components, and CORS.
- **ML:** 64 passed.
- **Typecheck:** clean.
