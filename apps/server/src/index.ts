import { createApp } from "./app.js";
import { checkDb, prisma } from "./lib/db.js";
import { loadEnv } from "./lib/env.js";
import { devAuth } from "./lib/auth.js";
import { createProvider } from "./llm/index.js";
import { chatService, ensureCharacter } from "./chat/service.js";

const env = loadEnv();
const llm = createProvider(env);
await ensureCharacter(prisma);

const app = createApp({
  checkDb,
  chat: {
    service: chatService({ prisma, llm, historyTurns: env.HISTORY_TURNS }),
    auth: devAuth(prisma, { enabled: true, accessKey: env.APP_ACCESS_KEY }),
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
