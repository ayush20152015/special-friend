import { createHash } from "node:crypto";
import { setDefaultResultOrder } from "node:dns";
import { setDefaultAutoSelectFamily } from "node:net";

// Render's outbound IPv6 to api.telegram.org can hang (ETIMEDOUT). Prefer IPv4 and race address families.
setDefaultResultOrder("ipv4first");
setDefaultAutoSelectFamily(true);
import { createApp } from "./app.js";
import { checkDb, prisma } from "./lib/db.js";
import { createCache } from "./cache/cache.js";
import { createEmbeddingProvider } from "./embeddings/index.js";
import { vectorStore } from "./embeddings/store.js";
import { loadEnv } from "./lib/env.js";
import { authService } from "./auth/service.js";
import { requireAuth } from "./auth/middleware.js";
import { createProvider } from "./llm/index.js";
import { connectorQueue } from "./connector/queue.js";
import { chatService } from "./chat/service.js";
import { seedCharacter } from "./character/seed.js";
import { preferencesService } from "./proactive/preferences.js";
import { proactiveScheduler } from "./proactive/scheduler.js";
import { TelegramClient } from "./telegram/client.js";
import { BOT_COMMANDS, telegramBot, telegramChannel } from "./telegram/bot.js";
import { TELEGRAM_WEBHOOK_PATH } from "./routes/telegram.js";
import { telegramWatchdog } from "./telegram/watchdog.js";
import { startKeepAwake } from "./lib/keepAwake.js";
import { createBehaviourController } from "./behaviour/controller.js";
import { personalizationJob } from "./personalization/job.js";

const env = loadEnv();
// Claude session connector: when on, a Claude session connected over MCP writes replies; Gemini is the backup.
const connector = env.CLAUDE_CONNECTOR_TOKEN ? connectorQueue({ replyTimeoutMs: env.CLAUDE_CONNECTOR_TIMEOUT_MS }) : null;
const llm = createProvider(env, connector?.provider);
await seedCharacter(prisma);

const cache = createCache(env.REDIS_URL, {
  prefix: env.REDIS_KEY_PREFIX,
  recentMax: env.CACHE_RECENT_MAX,
  recentTtlS: env.CACHE_RECENT_TTL_S,
  sessionTtlS: env.CACHE_SESSION_TTL_S,
  profileTtlS: env.CACHE_PROFILE_TTL_S,
  behaviourTtlS: env.CACHE_BEHAVIOUR_TTL_S,
  responseTtlS: env.CACHE_RESPONSE_TTL_S,
});

const jwtCfg = { secret: env.JWT_SECRET, expiresIn: env.JWT_EXPIRES_IN };
const embedder = createEmbeddingProvider(env);
const behaviour = createBehaviourController(env);
const chat = chatService({ prisma, llm, cache, embedder, behaviour, historyTurns: env.HISTORY_TURNS, dailyMessageLimit: env.DAILY_MESSAGE_LIMIT });
const prefs = preferencesService(prisma, cache);

// Telegram bot: on when TELEGRAM_BOT_TOKEN is set. The webhook secret defaults to a hash of the token
// (Telegram only allows A-Z a-z 0-9 _ - in it, so a hex digest fits).
const tg = env.TELEGRAM_BOT_TOKEN
  ? {
      client: new TelegramClient(env.TELEGRAM_BOT_TOKEN),
      secret:
        env.TELEGRAM_WEBHOOK_SECRET ??
        createHash("sha256").update(`telegram-webhook:${env.TELEGRAM_BOT_TOKEN}`).digest("hex"),
    }
  : null;

const publicUrl = env.PUBLIC_URL ?? env.RENDER_EXTERNAL_URL;
const watchdog =
  tg && publicUrl
    ? telegramWatchdog({ api: tg.client, expectedUrl: `${publicUrl.replace(/\/$/, "")}${TELEGRAM_WEBHOOK_PATH}`, secret: tg.secret })
    : null;

const tgBot = tg ? telegramBot({ prisma, chat, prefs, api: tg.client }) : null;

const personalization = env.PERSONALIZATION_JOB_SECRET
  ? { job: personalizationJob({ prisma, llm, candidates: chat.candidates, cache, embedder, retentionDays: env.RETENTION_DAYS }), secret: env.PERSONALIZATION_JOB_SECRET }
  : undefined;

const app = createApp({
  connector: connector && env.CLAUDE_CONNECTOR_TOKEN ? { queue: connector, token: env.CLAUDE_CONNECTOR_TOKEN } : undefined,
  corsOrigins: env.CORS_ORIGINS?.split(",").map((o) => o.trim()).filter(Boolean),
  personalization,
  components: async () => {
    const last = await prisma.personalizationRun.findFirst({ orderBy: { startedAt: "desc" } });
    return {
      embeddings: embedder?.model ?? "off",
      behaviour: behaviour.name,
      ...(connector ? { connector: connector.status() } : {}),
      nightly: last ? { status: last.status, runDate: last.runDate, finishedAt: last.finishedAt?.toISOString() ?? null } : null,
    };
  },
  checkDb,
  telegramStatus: watchdog ? () => ({ ...watchdog.status(), ...tgBot!.stats() }) : undefined,
  cacheStatus: cache.status,
  api: { auth: authService(prisma, jwtCfg, { onDelete: cache.forgetUser }), chat, prefs, requireAuth: requireAuth(prisma, jwtCfg) },
  telegram: tg && tgBot ? { bot: tgBot, secret: tg.secret } : undefined,
});

// Embed lore and memories that have no vector yet (first boot, new lore, or a new embedding model).
if (embedder) {
  vectorStore(prisma)
    .backfill(embedder)
    .then((n) => console.log(`[embeddings] model=${embedder.model} backfilled lore=${n.lore} memories=${n.memories}`))
    .catch((err) => console.warn("[embeddings] backfill failed:", err.message));
}

const server = app.listen(env.PORT, () => {
  console.log(`[server] listening on http://localhost:${env.PORT} (llm=${llm.name}${connector ? "+backup" : ""}, telegram=${tg ? "on" : "off"}, cache=${env.REDIS_URL ? "redis" : "off"}, embeddings=${embedder?.model ?? "off"}, behaviour=${behaviour.name}, nightly=${personalization ? "on" : "off"}, keep-awake=${stopKeepAwake ? `${keepAwakeMs / 60000}min` : "off"})`);
});

let stopScheduler: (() => void) | null = null;
const stopWatchdog: Array<() => void> = [];
const keepAwakeMs = env.KEEP_AWAKE_INTERVAL_MS ?? (env.RENDER_EXTERNAL_URL ? 10 * 60_000 : 0);
const stopKeepAwake = publicUrl && keepAwakeMs > 0 ? startKeepAwake(publicUrl, keepAwakeMs) : null;
if (tg) {
  // Point Telegram at this server on every boot (idempotent), then keep checking it: the watchdog
  // re-registers the webhook if it drifts or Telegram reports delivery errors, and reports on /health.
  if (publicUrl && watchdog) {
    tg.client
      .setWebhook(`${publicUrl.replace(/\/$/, "")}${TELEGRAM_WEBHOOK_PATH}`, tg.secret)
      .then(() => console.log("[telegram] webhook registered"))
      .catch((err) => console.error("[telegram] webhook registration failed:", err.message))
      .finally(() => stopWatchdog.push(watchdog.start(env.TELEGRAM_WATCHDOG_INTERVAL_MS)));
  } else {
    console.warn("[telegram] no PUBLIC_URL/RENDER_EXTERNAL_URL: webhook not registered");
  }
  tg.client.setMyCommands(BOT_COMMANDS).catch((err) => console.error("[telegram] setMyCommands failed:", err.message));

  // Good morning / good night / check-ins. Runs every minute while the server is awake; a scheduled
  // GitHub Action wakes the free Render instance regularly (see .github/workflows/wake-scheduler.yml).
  stopScheduler = proactiveScheduler({ prisma, chat, llm, channel: telegramChannel(tg.client) }).start(env.SCHEDULER_INTERVAL_MS);
  console.log("[scheduler] started");
}

async function shutdown() {
  stopScheduler?.();
  stopWatchdog.forEach((s) => s());
  stopKeepAwake?.();
  server.close();
  await chat.idle();
  await cache.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
