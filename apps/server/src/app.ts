import { connectorRouter } from "./connector/mcp.js";
import type { ConnectorQueue } from "./connector/queue.js";
import { internalRouter } from "./routes/internal.js";
import type { PersonalizationJob } from "./personalization/job.js";
import express, { type RequestHandler } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { healthRouter } from "./routes/health.js";
import { conversationsRouter } from "./routes/conversations.js";
import { authRouter } from "./routes/auth.js";
import { telegramRouter } from "./routes/telegram.js";
import { meRouter } from "./routes/me.js";
import type { PreferencesService } from "./proactive/preferences.js";
import type { TelegramBot } from "./telegram/bot.js";
import { errorHandler, notFound } from "./lib/errors.js";
import type { ChatService } from "./chat/service.js";
import type { AuthService } from "./auth/service.js";

export interface AppDeps {
  /** Claude session connector (MCP). */
  connector?: { queue: ConnectorQueue; token: string };
  /** Allowed browser origins; empty/undefined = any (development). */
  corsOrigins?: string[];
  checkDb: () => Promise<boolean>;
  /** Redis status for /health; omitted when there is no cache layer. */
  cacheStatus?: () => "ok" | "down" | "disabled";
  components?: () => Promise<NonNullable<import("@sf/shared").HealthResponse["components"]>>;
  telegramStatus?: () => NonNullable<import("@sf/shared").HealthResponse["telegram"]>;
  /** Optional so health-only tests don't need a database. */
  api?: {
    auth: AuthService;
    chat: ChatService;
    prefs: PreferencesService;
    requireAuth: RequestHandler;
    /** Max signup/login attempts per IP per 15 minutes. */
    authAttemptsPer15Min?: number;
    requestsPerMinute?: number;
    llmRequestsPerMinute?: number;
  };
  /** Telegram webhook; omitted when no bot token is configured. */
  telegram?: { bot: TelegramBot; secret: string };
  /** Nightly personalization trigger; off unless PERSONALIZATION_JOB_SECRET is set. */
  personalization?: { job: PersonalizationJob; secret: string };
}

export function createApp(deps: AppDeps) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1); // Render sits behind one proxy; needed for per-IP rate limits.
  app.use(helmet());
  // Browsers may only call the API from the listed origins (the website). Requests without an Origin header
  // (Telegram, the native app, curl) are unaffected; auth is by bearer token, never cookies.
  app.use(cors(deps.corsOrigins?.length ? { origin: deps.corsOrigins } : {}));
  app.use(express.json({ limit: "16kb" }));
  // Before the per-IP limiter: all Telegram traffic arrives from Telegram's few IPs.
  if (deps.telegram) app.use(telegramRouter(deps.telegram.bot, deps.telegram.secret));
  // Before the per-IP limiter: the session long-polls from one IP.
  if (deps.connector) app.use(connectorRouter(deps.connector.queue, deps.connector.token));
  if (deps.personalization) app.use(internalRouter(deps.personalization.job, deps.personalization.secret));
  app.use(rateLimit({ windowMs: 60_000, limit: deps.api?.requestsPerMinute ?? 120, standardHeaders: "draft-7", legacyHeaders: false }));

  app.use(healthRouter(deps.checkDb, deps.cacheStatus, deps.telegramStatus, deps.components));

  if (deps.api) {
    const { auth, chat, requireAuth } = deps.api;
    // Slow down password guessing and mass sign-ups.
    const authLimit = rateLimit({ windowMs: 15 * 60_000, limit: deps.api.authAttemptsPer15Min ?? 20, standardHeaders: "draft-7", legacyHeaders: false });
    app.use(["/auth/signup", "/auth/login"], authLimit);
    app.use(authRouter(auth, requireAuth));

    // Tighter limit on endpoints that cost LLM tokens.
    const llmLimit = rateLimit({ windowMs: 60_000, limit: deps.api.llmRequestsPerMinute ?? 20, standardHeaders: "draft-7", legacyHeaders: false });
    app.use("/conversations/:id/messages", (req, res, next) => (req.method === "POST" ? llmLimit(req, res, next) : next()));
    app.use("/conversations/:id/retry", llmLimit);
    app.use("/conversations", requireAuth, conversationsRouter(chat));
    app.use("/me", requireAuth, meRouter(chat, deps.api.prefs));
  }

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
