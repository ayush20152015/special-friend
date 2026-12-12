import { createApp } from "./app.js";
import { checkDb, prisma } from "./lib/db.js";
import { loadEnv } from "./lib/env.js";
import { authService } from "./auth/service.js";
import { requireAuth } from "./auth/middleware.js";
import { createProvider } from "./llm/index.js";
import { chatService, ensureCharacter } from "./chat/service.js";

const env = loadEnv();
const llm = createProvider(env);
await ensureCharacter(prisma);

const jwtCfg = { secret: env.JWT_SECRET, expiresIn: env.JWT_EXPIRES_IN };

const app = createApp({
  checkDb,
  api: {
    auth: authService(prisma, jwtCfg),
    chat: chatService({ prisma, llm, historyTurns: env.HISTORY_TURNS, dailyMessageLimit: env.DAILY_MESSAGE_LIMIT }),
    requireAuth: requireAuth(prisma, jwtCfg),
  },
});

const server = app.listen(env.PORT, () => {
  console.log(`[server] listening on http://localhost:${env.PORT} (llm=${llm.name})`);
});

async function shutdown() {
  server.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
