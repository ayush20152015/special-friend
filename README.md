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
- [ ] M1 — text chat with an LLM (Gemini Flash by default; `mock` provider needs no key)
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

## Commands

| Command | What it does |
|---|---|
| `npm test` | Server unit tests (Vitest + supertest) |
| `npm run typecheck` | TypeScript across all workspaces |
| `npm run migrate` | Create/apply dev migrations |
| `npm run migrate:deploy -w @sf/server` | Apply migrations in production (never `db push`) |
| `npm run db:down` | Stop Postgres |

## Principles

API keys stay on the server and never go into the mobile app. Logs never contain message content.
The three memory domains (character lore, user memory and relationship memory) live in separate tables.
