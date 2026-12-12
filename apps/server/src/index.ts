import { createApp } from "./app.js";
import { checkDb, prisma } from "./lib/db.js";
import { loadEnv } from "./lib/env.js";

const env = loadEnv();
const app = createApp({ checkDb });

const server = app.listen(env.PORT, () => {
  console.log(`[server] listening on http://localhost:${env.PORT}`);
});

async function shutdown() {
  server.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
