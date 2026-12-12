import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { healthRouter } from "./routes/health.js";
import { errorHandler, notFound } from "./lib/errors.js";

export interface AppDeps {
  checkDb: () => Promise<boolean>;
}

export function createApp(deps: AppDeps) {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(cors());
  app.use(express.json({ limit: "16kb" }));
  app.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: "draft-7", legacyHeaders: false }));

  app.use(healthRouter(deps.checkDb));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
