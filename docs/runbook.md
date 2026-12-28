# Runbook

Everything runs on Render (free plan), from the `main` branch with auto-deploy.
- **API:** `special-friend-api`, at https://special-friend-api.onrender.com
- **Website:** `special-friend-web`
- **Postgres:** `special-friend-db`, with pgvector
- **Redis-compatible Key Value:** `special-friend-cache`

## Is it healthy?
`GET /health` shows:
- `db` and `cache`;
- `telegram`: webhook state, `lastFailure` for the last message, and `updatesHandled`;
- `components`: the embedding model, the behaviour controller and the last nightly run.

Metrics: `curl -H "Authorization: Bearer $PERSONALIZATION_JOB_SECRET" $API/internal/metrics` returns:
- LLM requests, errors, error kinds and latency;
- behaviour fallback rate and policy rules applied;
- Telegram outcomes.

They reset on every restart.

## The bot isn't replying
1. Open `/health` and look at `telegram`.
   - **`lastOutcome: llm_error` and `lastFailure` mentioning `429 RESOURCE_EXHAUSTED`:** the Gemini quota is
     used up. The server already tries `GEMINI_FALLBACK_MODELS`. Otherwise wait for the daily reset
     (around 13:30 IST) or enable billing in Google AI Studio.
   - **`lastOutcome: llm_error` and `lastFailure` mentioning `llm_timeout` or `404`:** every model in the chain
     failed. The `[llm] provider #N failed` log lines say why for each one. A `404` means Google retired that
     model: update `GEMINI_MODEL` or `GEMINI_FALLBACK_MODELS`.
   - **`webhook` other than `ok`:** read `checkError`. `401` means a bad `TELEGRAM_BOT_TOKEN`; a network
     error means Render can't reach Telegram. The watchdog repairs the webhook within 10 minutes.
   - **`updatesHandled` is 0 after you message the bot:** Telegram isn't reaching this server. Another
     process with the same token, such as a local `npm run dev`, may have taken the webhook. Stop it and
     restart the API, which re-registers the webhook on boot.
2. Render dashboard → `special-friend-api` → Logs. Look for `[telegram]`, `[llm]` and `[behaviour]` lines.
   They hold metadata only.

## Claude session connector
- `/health` → `components.connector.online` is true while a session is polling.
- If replies come from Gemini (`providerModel` is not `claude-session`) while you expect the session, check
  that the session is still running and `lastPollAt` is recent.
- If replies take too long, the session is slow or busy: `timedOut` counts the messages Gemini answered
  after the 90 s wait.

## Deploy and roll back
- **Deploy:** merge to `main`. Render builds, runs `prisma migrate deploy`, then starts.
- **Check a deploy:**
  ```bash
  gh api "repos/ayush20152015/special-friend/deployments?sha=<sha>"
  ```
- **Roll back code:** Render → service → Deploys → pick the previous deploy → Redeploy. Or revert the
  commit on `main`.
- **Migrations** are additive so far (new tables and columns), so older code runs fine on a newer schema.
  Never roll back by editing `_prisma_migrations`. To undo a migration, write a new one that reverses it.

## Rotating secrets
| Secret | Where | Effect of rotating |
|---|---|---|
| `JWT_SECRET` | Render | Everyone is logged out |
| `GEMINI_API_KEY` | Render | None |
| `TELEGRAM_BOT_TOKEN` | Render (new token from @BotFather) | The webhook secret changes with it; re-registered on boot |
| `PERSONALIZATION_JOB_SECRET` | Render **and** GitHub repository secret, same value | Mismatch → nightly workflow gets 401 |

After changing a Render env var, the service restarts by itself.

## Nightly personalization
- GitHub Actions → "Nightly personalization" runs at 18:30 UTC (00:00 IST). To run it by hand, use
  "Run workflow" with an optional date.
- Check the outcome with `GET /internal/personalization/runs/latest` (bearer), or `components.nightly` on
  `/health`.
- **On failure:** read `errorSummary` (error kinds only), fix the cause, and run it again for the same date.
  It reprocesses the same window without making duplicates. A crashed run stays `running` for at most an
  hour before another can start.
- **If GitHub paused the schedule** (after 60 days with no repo activity), re-enable it in the Actions tab.
  The same applies to "Wake scheduler".

## Free-tier limits and dates
- **Postgres free instance expires around 2027-01-11.** Before then, upgrade it or export and restore into a
  new database:
  ```bash
  pg_dump "$OLD_URL" > dump.sql
  ```
  ```bash
  psql "$NEW_URL" < dump.sql
  ```
  pgvector is needed on the new database. After restoring, update `DATABASE_URL`.
- **API sleep:** the free API sleeps after 15 idle minutes. The server pings itself every 10 minutes
  (`KEEP_AWAKE_INTERVAL_MS`), which uses about 744 of the 750 free hours a month.
- **Redis:** Key Value free has no persistence. Losing it only costs cache hits.
- **ML model:** the MuRIL model doesn't fit in 512 MB. Production uses the rules controller.
