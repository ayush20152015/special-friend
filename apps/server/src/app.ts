import express, { type RequestHandler } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { healthRouter } from "./routes/health.js";
import { conversationsRouter } from "./routes/conversations.js";
import { errorHandler, notFound } from "./lib/errors.js";
import type { ChatService } from "./chat/service.js";

export interface AppDeps {
  checkDb: () => Promise<boolean>;
  /** Optional so health-only tests don't need a database. */
  chat?: { service: ChatService; auth: RequestHandler };
}

export function createApp(deps: AppDeps) {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(cors());
  app.use(express.json({ limit: "16kb" }));
  app.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: "draft-7", legacyHeaders: false }));

  app.use(healthRouter(deps.checkDb));

  if (deps.chat) {
    // Tighter limit on endpoints that cost LLM tokens.
    const llmLimit = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: "draft-7", legacyHeaders: false });
    app.use("/conversations/:id/messages", (req, res, next) => (req.method === "POST" ? llmLimit(req, res, next) : next()));
    app.use("/conversations/:id/retry", llmLimit);
    app.use(deps.chat.auth, conversationsRouter(deps.chat.service));
  }

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
