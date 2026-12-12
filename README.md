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
- [ ] M2 — character lore + user memory · [ ] M3 — relationship/mood engine · [ ] M4 — notifications

## Setup

Requirements: Node 20+, Docker Desktop, and Expo Go on your phone.

```bash
cp .env.example .env        # then edit values; never commit .env
npm install
npm run db:up               # Postgres 16 in Docker
npm run migrate             # apply Prisma migrations
npm run dev:server          # http://localhost:4000/health
npm run dev:mobile          # scan the QR code with Expo Go
```

To reach the server from a phone, set `EXPO_PUBLIC_API_URL` in `.env` to your computer's LAN IP
(for example `http://192.168.1.10:4000`). It must be on the same Wi-Fi.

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
2. Optionally use `/setuserpic` to give the bot Aanya's avatar (`apps/mobile/assets/avatar.jpg`), and
   `/setcommands` to add: `start - say hi`, `help - commands`, `delete - delete my data`.
3. On Render, open `special-friend-api`, go to **Environment**, set `TELEGRAM_BOT_TOKEN`, and save. It redeploys.
4. On startup the server registers its webhook (`/telegram/webhook`) with Telegram. Look for
   `[telegram] webhook registered` in the logs. Then open your bot in Telegram and press **Start**.

Commands: `/start`, `/help`, and `/delete`, which erases the user's account and chat history.
Only private chats are answered. Text only for now.

## Commands

| Command | What it does |
|---|---|
| `npm test` | Server unit and integration tests (needs `npm run db:up`; uses a separate `test` schema) |
| `npm run typecheck` | TypeScript across all workspaces |
| `npm run migrate` | Create/apply dev migrations |
| `npm run migrate:deploy -w @sf/server` | Apply migrations in production (never `db push`) |
| `npm run db:down` | Stop Postgres |

## Principles

API keys stay on the server and never go into the mobile app. Logs never contain message content.
The three memory domains (character lore, user memory and relationship memory) live in separate tables.
