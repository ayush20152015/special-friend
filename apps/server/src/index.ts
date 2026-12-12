import { createHash } from "node:crypto";
import { createApp } from "./app.js";
import { checkDb, prisma } from "./lib/db.js";
import { loadEnv } from "./lib/env.js";
import { authService } from "./auth/service.js";
import { requireAuth } from "./auth/middleware.js";
import { createProvider } from "./llm/index.js";
import { chatService, ensureCharacter } from "./chat/service.js";
import { TelegramClient } from "./telegram/client.js";
import { telegramBot } from "./telegram/bot.js";
import { TELEGRAM_WEBHOOK_PATH } from "./routes/telegram.js";

const env = loadEnv();
const llm = createProvider(env);
await ensureCharacter(prisma);

const jwtCfg = { secret: env.JWT_SECRET, expiresIn: env.JWT_EXPIRES_IN };

const chat = chatService({ prisma, llm, historyTurns: env.HISTORY_TURNS, dailyMessageLimit: env.DAILY_MESSAGE_LIMIT });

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

const app = createApp({
  checkDb,
  api: {
    auth: authService(prisma, jwtCfg),
    chat,
    requireAuth: requireAuth(prisma, jwtCfg),
  },
  telegram: tg ? { bot: telegramBot({ prisma, chat, api: tg.client }), secret: tg.secret } : undefined,
});

const server = app.listen(env.PORT, () => {
  console.log(`[server] listening on http://localhost:${env.PORT} (llm=${llm.name}, telegram=${tg ? "on" : "off"})`);
});

// Point Telegram at this server on every boot (idempotent).
const publicUrl = env.PUBLIC_URL ?? env.RENDER_EXTERNAL_URL;
if (tg && publicUrl) {
  tg.client
    .setWebhook(`${publicUrl.replace(/\/$/, "")}${TELEGRAM_WEBHOOK_PATH}`, tg.secret)
    .then(() => console.log("[telegram] webhook registered"))
    .catch((err) => console.error("[telegram] webhook registration failed:", err.message));
}

async function shutdown() {
  server.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
