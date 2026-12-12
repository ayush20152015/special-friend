import { Router } from "express";
import type { HealthResponse } from "@sf/shared";

export function healthRouter(checkDb: () => Promise<boolean>, cacheStatus?: () => "ok" | "down" | "disabled") {
  const router = Router();
  router.get("/health", async (_req, res) => {
    const dbOk = await checkDb();
    const body: HealthResponse = {
      status: "ok",
      db: dbOk ? "ok" : "error",
      ...(cacheStatus ? { cache: cacheStatus() } : {}),
      time: new Date().toISOString(),
    };
    res.status(dbOk ? 200 : 503).json(body);
  });
  return router;
}
