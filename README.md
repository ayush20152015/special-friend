# The Special Friend

A mobile-first AI companion app: one fixed fictional AI character, speaking Hindi, Hinglish and English.
The app always makes clear that she is an AI character.

## Structure

```
apps/mobile      Expo (React Native) app, TypeScript
apps/server      Express API + Prisma (PostgreSQL)
packages/shared  API contracts (zod schemas + types) used by both
```

## Status

- [x] M0 — foundation: health endpoint, validation/error handling, full schema + initial migration, chat screen shell
- [x] M1 — text chat: dev auth, conversation endpoints, LLM provider layer (mock + Gemini), prompt assembly, retries
- [x] Website (Expo web on Render), email/password accounts with JWT, Telegram bot
- [x] M2 — character lore canon, user memory (with review/correct/delete), relationship memory and summaries
- [x] M3 — relationship stages, mood policy, hybrid lore reveals
- [x] M4 — good morning / good night / check-ins on Telegram, with timezone, quiet hours, caps and opt-out
- [x] v2 brief, Phase 1: Redis cache for recent messages and settings, with Postgres fallback
- [x] v2 brief, Phase 2: pgvector retrieval for memories and lore, memory provenance and correction history,
  suggested memories with explicit confirmation and opt-in consent
- [x] v2 brief, Phase 3: Behaviour Controller ML pipeline in [`ml/`](ml/README.md): dataset schema and licence
  manifest, preprocessing, multi-task model with masked losses, training/evaluation, XLM-R vs MuRIL
  benchmark and a research-only baseline checkpoint
- [x] v2 brief, Phase 4: Behaviour Controller in chat (rules by default, optional ML service), safety policy,
  user-confirmed reply-style profile with versioning, change log and feedback; `/style` on Telegram and
  "Reply style" on the website. See [docs/reports/phase-4.md](docs/reports/phase-4.md)
- [x] v2 brief, Phase 5: nightly personalization job at 00:00 IST (idempotent per date, locked, incremental
  watermark, retries, run reports without content). See [docs/reports/phase-5.md](docs/reports/phase-5.md)
- [x] v2 brief, Phase 6: monitoring (`/health` components, `/internal/metrics`), data export
  (`GET /me/export`), retention, deletion audit, CORS lock-down, dependency audit. See
  [runbook](docs/runbook.md), [security & privacy checklist](docs/security-privacy-checklist.md) and the
  [final report](docs/reports/final-report.md)
  See [docs/implementation-plan.md](docs/implementation-plan.md)

## Setup

Requirements: Node 20+, Docker Desktop, and Expo Go on your phone.

```bash
cp .env.example .env        # then edit values; never commit .env
npm install
npm run db:up               # Postgres 16 + Redis 7 in Docker
npm run migrate             # apply Prisma migrations
npm run dev:server          # http://localhost:4000/health
npm run dev:mobile          # scan the QR code with Expo Go
```

To reach the server from a phone, set `EXPO_PUBLIC_API_URL` in `.env` to your computer's LAN IP
(for example `http://192.168.1.10:4000`). It must be on the same Wi-Fi.

## Claude session connector

Optional: a Claude session on your computer writes Aanya's replies through an MCP connector, and Gemini
answers whenever no session is online. See [docs/claude-connector.md](docs/claude-connector.md).

## Using a real LLM

The server uses the free offline `mock` provider by default. To chat with Gemini:

1. Get a free API key at Google AI Studio.
2. In `.env`, set `LLM_PROVIDER=gemini` and `GEMINI_API_KEY=<your key>`.
3. Restart `npm run dev:server`.

## API

Accounts use email + password. Passwords are hashed with bcrypt (cost 12). Sign-up and log-in return a JWT
(HS256, signed with `JWT_SECRET`, valid for `JWT_EXPIRES_IN`). Send it as `Authorization: Bearer <token>`
on every `/conversations` request. Each user can send `DAILY_MESSAGE_LIMIT` messages per rolling 24 hours.

| Route | Purpose |
|---|---|
| `GET /health` | Server and database status (no login needed) |
| `POST /auth/signup` `{email, password, displayName}` | Create an account; returns `{token, user}` |
| `POST /auth/login` `{email, password}` | Returns `{token, user}` |
| `GET /auth/me` | The logged-in user |
| `POST /conversations` | Get or create your conversation with the character |
| `GET /conversations/:id/messages` | History |
| `POST /conversations/:id/messages` `{content}` | Send; returns `{userMessage, reply}`. If the AI fails: 502/503/504, user message kept |
| `POST /conversations/:id/retry` | Ask for a reply to the last unanswered message |
| `DELETE /auth/me` | Delete the account and everything linked to it |
| `GET /me/memories/:id/revisions` | Correction history of a memory |
| `GET /me/memory-candidates` | Suggested memories awaiting a decision |
| `POST /me/memory-candidates/:id/confirm` \| `reject` | Keep or discard a suggestion |
| `GET` / `PUT /me/preferences` | Timezone, greeting times, check-ins, quiet hours, daily cap |
| `GET` / `POST /me/memories` `{text}` | List / add things she remembers about you |
| `PATCH` / `DELETE /me/memories/:id`, `DELETE /me/memories` | Correct, delete one, delete all |
| `GET /me/relationship` | Current stage and a plain explanation |
| `POST /me/relationship/slow-down` \| `reset` \| `pause` \| `resume` | Relationship controls |
| `GET` / `PUT /me/behaviour-profile` `{language?, responseLength?, humour?, romance?}` | Reply style; each change bumps the version |
| `GET /me/behaviour-profile/changes` | Who changed what in the reply style, and when |
| `GET /me/export` | Download everything stored about you (JSON) |
| `POST /me/feedback` `{kind, messageId?}` | 👍/👎, too long/short, more/less playful or romantic |

## How she works

Every reply is built from separate sources (`apps/server/src/chat/context.ts`):

- **Character lore** (`src/character/lore.ts`): her fixed fictional backstory, each fact tagged with topics,
  a sensitivity level and the stage it unlocks at. She shares it gradually: a fact comes up when the topic
  is relevant (with a short cooldown), or rarely at random (about 1 in 8 eligible turns, at most every
  few hours, never heavy content). Heavy memories only come up when the user raises a related topic, at
  stage 3+. Reveals are recorded so she doesn't repeat herself and stays consistent. She never invents
  biography that isn't in the canon.
- **User memory** (`src/memory/userMemory.ts`): facts the user explicitly asks her to remember
  ("remember that…", "yaad rakhna ki…", `/remember`, or the website's Settings), or suggestions they keep.
  Passwords, OTPs, PINs, ID and card numbers are refused. Each memory records its source, confidence and
  when it was last confirmed. Corrections win immediately and keep a revision history; deleting a memory
  deletes its history too. For each message only a few relevant memories are retrieved (keyword match plus
  pgvector similarity, `src/embeddings/`), with provenance, as quoted data the model must not obey.
- **Suggested memories** (`src/memory/candidates.ts`): for users who turn personalization on
  (`/personalization on` or Settings, off by default), the app can suggest facts from conversations. They
  are never used until the user keeps them (`/suggestions`, `/keep 1`, `/discard 1`, or Settings), expire
  after 14 days, and passing moods or sensitive details (health, religion, money, contact details) are
  filtered out. A suggestion that conflicts with an existing memory is shown as "replaces …".
- **Relationship memory** (`src/memory/relationshipMemory.ts`): milestones (stage changes, pauses,
  resets, each with a reason) and a short summary of every ~30 messages, so older context survives.
- **Relationship stage** (`src/relationship/`): 4 stages (getting to know each other → growing closer →
  emotional bonding → established). They advance from meaningful and personal conversations spread over
  days: only 10 exchanges count per day and each stage needs a minimum number of days, so message volume
  can't unlock anything. Nothing is paywalled and there are no streaks. Asking her to slow down pauses
  progress automatically; users can also slow down, pause or reset.
- **Mood** (`src/relationship/mood.ts`): a tone hint for the reply (concerned, happy, shy, playful,
  playfully annoyed after a long gap with an apology, sleepy late at night…), with the reason logged.
  It's a style hint only and never overrides the safety rules.

## Cache (Redis)

PostgreSQL is the source of truth. Redis (Render Key Value, free) only caches recent conversation turns
(`chat:{user}:recent`, 24 h) and settings (`user:{user}:profile_cache`, 1 h). Every message is written to
Postgres before the cache is touched. If Redis is missing or down, the API reads Postgres instead and
`/health` reports `"cache": "down"` without failing. Deleting an account also deletes the user's cache keys.
Key and TTL design: [docs/implementation-plan.md §4](docs/implementation-plan.md#4-redis-key-and-ttl-design).

## Good morning / good night

On Telegram she sends a good-morning (default 08:30) and good-night (default 22:30) message in the
user's timezone (default Asia/Kolkata), plus at most one light check-in a day for recently active users.

- Quiet hours (default 23:30–07:30) block everything. Max 3 app-initiated messages per day.
- She never sends more than 2 in a row without hearing back, and never guilt-trips about replies.
- Each message has an idempotency key (user + type + local date) stored before sending, so restarts or
  overlapping runs can't double-send. If a user blocks the bot, messages switch off.
- Messages are written by the LLM using recent conversation; if that fails, a safe template is sent.
- The scheduler runs inside the API every minute. The `Wake scheduler` GitHub Action pings the free
  Render instance every 10 minutes so it doesn't sleep through the morning.

Telegram users control it with `/settings`, `/morning 08:30|off`, `/night 22:30|off`,
`/quiet 23:30-07:30|off`, `/timezone Asia/Kolkata`, `/checkins on|off`, `/pause` and `/resume`.

## Deploying to Render

`render.yaml` is a Render Blueprint: a free web service for the API plus a free Postgres database,
in the Singapore region. **Every commit merged to `main` deploys automatically.**

One-time setup:

1. In the Render dashboard choose **New → Blueprint**, connect GitHub, and pick this repo (branch `main`).
2. When asked, paste your `GEMINI_API_KEY`. Render generates `JWT_SECRET` for you.
3. Wait for the first deploy, then open `https://<service>.onrender.com/health`. It should say `"db":"ok"`.
4. To point the mobile app at it, set `EXPO_PUBLIC_API_URL=https://<service>.onrender.com` in `.env` and restart Expo.

The Blueprint also creates **`special-friend-web`**, a free static site built from the Expo app
(`npm run build:web -w @sf/mobile`). Open its `onrender.com` URL and sign up with an email and password.
To try the website locally: `npm run start -w @sf/mobile -- --web`.

Migrations run automatically when the server starts (`prisma migrate deploy`).

Free-plan limits:
- The server sleeps after about 15 minutes idle, so the first message after that takes 30–60 seconds.
- Free Postgres databases expire 30 days after creation. Upgrade or recreate it before then.
- Sign-up is open to anyone. The per-user daily limit and per-IP rate limits cap Gemini spend, but someone
  could still make many accounts. Watch usage in Google AI Studio, and add email verification or invites if needed.
- There is no password reset or email verification yet.

## Telegram bot

The same character also chats on Telegram. Telegram users get their own accounts automatically, linked by
Telegram ID, and share the website's chat service: same prompt, history, daily limit and LLM.

Setup:

1. In Telegram, message **@BotFather** and send `/newbot`. Pick a name and username, then copy the **token**.
2. Optionally use `/setuserpic` to give the bot Aanya's avatar (`apps/mobile/assets/avatar.jpg`).
   The command menu is registered automatically on startup.
3. On Render, open `special-friend-api`, go to **Environment**, set `TELEGRAM_BOT_TOKEN`, and save. It redeploys.
4. On startup the server registers its webhook (`/telegram/webhook`) with Telegram. Look for
   `[telegram] webhook registered` in the logs. Then open your bot in Telegram and press **Start**.

Reliability (so the bot never goes quiet):
- Every message gets an answer. If something unexpected fails, she replies with a short apology instead of
  staying silent, and the error is logged (metadata only).
- A watchdog asks Telegram for the webhook's state every 10 minutes. It re-registers the webhook if it points
  elsewhere or Telegram reports recent delivery errors, and shows the result under `telegram` on `/health`
  (`webhook`, `pendingUpdates`, `lastError`).
- On Render the server pings its own `/health` every 10 minutes so the free instance doesn't sleep
  (`KEEP_AWAKE_INTERVAL_MS`, `0` turns it off). The GitHub "Wake scheduler" workflow is only a backup.

Commands: `/start`, `/help`, the greeting settings above, `/memories`, `/remember <text>`,
`/forget <n>|all`, `/personalization on|off`, `/suggestions`, `/keep <n>`, `/discard <n>`, `/relationship`, `/slow_down`, `/pause_progress`, `/resume_progress`,
`/reset_relationship`, and `/delete`, which erases the user's account and all their data.
Only private chats are answered. Text only for now.

## Commands

| Command | What it does |
|---|---|
| `npm test` | Server unit and integration tests (needs `npm run db:up`; uses a separate `special_friend_test` database and Redis DB 15) |
| `npm run typecheck` | TypeScript across all workspaces |
| `npm run eval -w @sf/server` | Behaviour evals against the real LLM (needs `LLM_PROVIDER=gemini` and a key in `.env`; add a filter like `-- safety`) |
| `npm run migrate` | Create/apply dev migrations |
| `npm run migrate:deploy -w @sf/server` | Apply migrations in production (never `db push`) |
| `npm run db:down` | Stop Postgres |

## Principles

API keys stay on the server and never go into the mobile app. Logs never contain message content.
The three memory domains (character lore, user memory and relationship memory) live in separate tables.
