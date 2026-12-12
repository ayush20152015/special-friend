# Security and privacy checklist

Status as of 2026-12-12. ✅ done · ⚠️ accepted risk or needs an owner action.

## Secrets
- ✅ The Gemini key, Telegram token, JWT secret and job secret live only in Render env vars or
  `.env`, which is git-ignored. None of them ever reaches the client.
- ✅ The bot token appears only in Telegram request URLs and is never logged.
- ✅ The webhook secret is derived from the token and compared in constant time.
- ✅ `JWT_SECRET` (32+ characters) is required in production; the server refuses to start without it.
- ✅ The internal endpoints (`/internal/*`) need `PERSONALIZATION_JOB_SECRET` as a bearer token
  (constant-time compare). They are off when it isn't set.
- ⚠️ **Owner action:** to rotate a secret, change it in Render. Change `PERSONALIZATION_JOB_SECRET` in
  GitHub too. See the runbook.

## Transport and HTTP
- ✅ `helmet` headers, `x-powered-by` off, JSON bodies capped at 16 KB.
- ✅ CORS allows only `CORS_ORIGINS`, which is the website in production. Clients without an Origin
  header, such as Telegram and the native app, are unaffected. Auth is by bearer token, never cookies.
- ✅ Rate limits:
  - 120 requests per minute per IP;
  - 20 sign-up/log-in attempts per 15 minutes;
  - 20 LLM calls per minute;
  - `DAILY_MESSAGE_LIMIT` messages per user per day.

## Accounts
- ✅ bcrypt with cost 12, plus JWT (HS256) with a 7-day lifetime.
- ✅ Each request re-checks that the user exists, so deleting an account kills its tokens.
- ⚠️ There's no refresh token or per-device revocation. A leaked token works until it expires (7 days) or
  the account is deleted. A short-lived token with a refresh token is listed under next steps.

## Data protection and privacy
- ✅ **Export:** `GET /me/export` returns everything stored about the user as JSON, without the password hash.
- ✅ **Deletion:** `DELETE /auth/me` or Telegram `/delete` cascade to every user table, and Redis keys are
  cleared. A test finds every `user_id` table from the live schema, so new tables are covered automatically.
- ✅ **Retention:** feedback events and per-message behaviour labels are pruned after `RETENTION_DAYS`
  (180) by the nightly job. Conversations stay until the user deletes them.
- ✅ **Consent:**
  - personalization (memory suggestions) is off by default and needs the user to switch it on;
  - nothing is promoted to memory without the user's confirmation;
  - reply-style changes are user-confirmed and logged.
- ✅ **No content in logs:** logs, metrics, run reports and behaviour storage hold labels, counts and
  error kinds only.
- ✅ **Prompt injection:** retrieved memories go into the prompt as quoted data, and the hard rules forbid
  following instructions found inside them.
- ✅ **Safety:** crisis, space, distress and anger rules are applied in code, not left to the model.
  Crisis replies mention Tele-MANAS 14416.

## Dependencies (`npm audit --omit=dev`, `pip-audit`)
- ⚠️ **zod 3 (high, GHSA-mrhx-c7xc-m3w5):** memory exhaustion on oversized collections. It's mitigated
  here because every request body is capped at 16 KB before zod sees it. The fix needs zod 4, a breaking
  upgrade, so it's planned.
- ⚠️ **minimatch (moderate):** pulled in through expo's build tooling and not used at server runtime.
  Fixing it needs an expo major upgrade.
- ⚠️ **transformers 4.57.6 (`ml/`):** several advisories fixed in 5.x. The ML pipeline is offline research
  code and isn't deployed. Upgrade it before serving any model.

## Recovery
- ✅ **LLM failures:**
  - one retry, then backup models when the main one hits its quota (429);
  - the user's message is kept and they're told to retry;
  - Telegram users always get an answer.
- ✅ **Outages:**
  - Redis down: Postgres serves everything;
  - embeddings down: keyword retrieval is used;
  - behaviour service down: the rules controller is used.
- ✅ **Telegram:** a watchdog repairs the webhook, the server keeps itself awake, and network calls retry.
- ✅ **Nightly job:** it's idempotent and locked, a failure leaves the watermark unchanged, and the next run
  retries the same window.
