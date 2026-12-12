import { Router } from "express";
import type { HealthResponse } from "@sf/shared";

export function healthRouter(
  checkDb: () => Promise<boolean>,
  cacheStatus?: () => "ok" | "down" | "disabled",
  telegramStatus?: () => NonNullable<HealthResponse["telegram"]>,
  components?: () => Promise<NonNullable<HealthResponse["components"]>>,
) {
  const router = Router();
  router.get("/health", async (_req, res) => {
    const dbOk = await checkDb();
    const body: HealthResponse = {
      status: "ok",
      db: dbOk ? "ok" : "error",
      ...(cacheStatus ? { cache: cacheStatus() } : {}),
      ...(telegramStatus ? { telegram: telegramStatus() } : {}),
      ...(components ? { components: await components().catch(() => undefined) } : {}),
      time: new Date().toISOString(),
    };
    res.status(dbOk ? 200 : 503).json(body);
  });
  return router;
}
