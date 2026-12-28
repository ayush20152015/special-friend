# Claude session connector

Aanya's replies can be written by a **Claude session on your own computer** instead of Gemini. The server
offers an MCP connector. A Claude session connects to it, waits for messages, writes each reply in
character, and sends it back. Gemini stays as the backup.

```
user ─▶ API ─▶ reply queue ◀── get_reply_jobs ── Claude session (your laptop)
             ◀─ reply ◀────── submit_reply ──────┘
             └─ no session online / no reply in 90 s ─▶ Gemini (backup)
```

## How it behaves
- **The server still builds everything:** the prompt, memories, lore, relationship stage, the behaviour
  safety policy, and the reply-length check. The session only writes the text.
- **When it counts as online:** a session is online if it called `get_reply_jobs` in the last 90 seconds.
- **When Gemini answers instead:**
  - if no session is online, Gemini answers at once, with no waiting;
  - if the session doesn't reply within `CLAUDE_CONNECTOR_TIMEOUT_MS` (90 s), Gemini answers and the late
    reply is refused.
- **Proactive messages and summaries** (good morning, good night, chat summaries) go through the same
  route.
- **Monitoring:** `/health` → `components.connector` shows `online`, `lastPollAt`, `pending`, `answered`,
  `timedOut` and `skippedOffline`. Replies written by the session are stored with model `claude-session`.

## 1. Turn it on (Render)
1. Make a token: `openssl rand -hex 32`.
2. In Render, on **special-friend-api → Environment**, add `CLAUDE_CONNECTOR_TOKEN` with that value. The
   service restarts by itself.
3. Check `/health`: `components.connector` should appear, with `online: false` until a session connects.

Treat the token like a password. Anyone holding it can read the prompts (including users' messages) and
write replies.

## 2. Connect a Claude Code session (recommended)
Add the connector once, in a terminal:
```bash
claude mcp add --transport http special-friend https://special-friend-api.onrender.com/mcp --header "Authorization: Bearer <your token>"
```

Let it use the connector's tools without asking every time. Add this to `.claude/settings.local.json`
in the folder you start the session from:
```json
{ "permissions": { "allow": ["mcp__special-friend__get_reply_jobs", "mcp__special-friend__submit_reply", "mcp__special-friend__connector_status"] } }
```

Start a session dedicated to this (a fresh session, not your coding one) and give it:
```
You are the reply writer for The Special Friend. Follow the special-friend connector's instructions:
call get_reply_jobs, answer every job in character with submit_reply, and keep looping. Don't stop
between jobs, don't summarise, and never use other tools.
```
The session keeps itself going. If it ever stops (usage limit, a restart, a closed window), start it again.
Until then, Gemini answers.

## Trigger mode (recommended): wake only when there's a message
Polling with `get_reply_jobs` spends your Claude usage every 45 seconds even when nobody is chatting. In
trigger mode, a small script does the waiting instead and costs nothing:

- **The script:** `scripts/connector-wait.sh` holds `GET /connector/wait` open. That keeps the session
  online, and the script exits with `jobs=N` the moment a message is waiting.
- **The session:** it runs the script as a **background Bash task** and goes idle. When the script exits, the
  session wakes, calls `get_reply_jobs` with `wait_seconds: 0`, answers every job, and runs the script
  again.
- **Usage:** Claude usage is spent only on real messages.

Session prompt for trigger mode:
```
Reply writer for The Special Friend, trigger mode. Loop:
1. Run `sh scripts/connector-wait.sh` with the Bash tool and run_in_background: true, then stay idle. Don't use
   Monitor (it expires after 30 minutes). The script exits when messages are waiting.
2. When it exits, call get_reply_jobs (wait_seconds 0), answer every job in character with submit_reply,
   and call get_reply_jobs once more (wait_seconds 0) to catch anything that arrived meanwhile.
3. Go back to step 1, also if the script stopped for any other reason, except "token rejected": then stop and
   say so. Keep exactly one copy running. Use no other tools.
```

**Why not Monitor?** It has to be restarted every 30 minutes. On 15 Dec 2026 one restart hit a network drop, the
session's turn failed, and nothing woke it again. The script itself retries for as long as it takes.

**Keeping the Mac awake:** on mains power the script stops the Mac from idle-sleeping while it waits. On battery, or
with the lid closed, the Mac sleeps and Gemini answers until it wakes. `SF_KEEP_AWAKE=0` turns this off.

## Other clients
- **Claude desktop app (Code tab):** add the same MCP server, then start a session in the same way.
- **claude.ai custom connector:** use the URL `https://special-friend-api.onrender.com/mcp/<your token>`.
  The token is part of the URL, so keep it private. A normal chat doesn't keep looping by itself, so this
  is only useful for testing.

## Limits and trade-offs
- **Speed:** replies take as long as the session: usually 5–30 seconds, longer under load. Users see
  "typing…" on Telegram while they wait.
- **Your plan's usage:** the session spends your Claude usage on every message, plus a little each time it
  checks in, about once every 45 seconds even when nobody is chatting. When your limit runs out, Gemini
  takes over.
- **Your laptop:** if it sleeps deeply, loses network, restarts or closes the session, Gemini takes over
  within 90 seconds.
- **Terms of use:** check that using your Claude plan to answer other people's messages fits Anthropic's
  terms for your plan.

## Turning it off
Remove `CLAUDE_CONNECTOR_TOKEN` in Render. The `/mcp` endpoint disappears and Gemini answers everything.
