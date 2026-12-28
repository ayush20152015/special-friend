import { metrics } from "../lib/metrics.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { PersonalizationJob } from "../personalization/job.js";

const sha = (s: string) => createHash("sha256").update(s).digest();

/** Bearer check with a constant-time compare. */
function requireSecret(secret: string): RequestHandler {
  return (req, res, next) => {
    const given = /^Bearer (.+)$/.exec(req.header("authorization") ?? "")?.[1];
    if (!given || !timingSafeEqual(sha(given), sha(secret))) return res.status(401).json({ error: { code: "unauthorized", message: "Bad job token" } });
    next();
  };
}

const RunBody = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict();
/** Counts and status only. */
const view = (r: Awaited<ReturnType<PersonalizationJob["latest"]>>) =>
  r && { id: r.id, runDate: r.runDate, status: r.status, attempt: r.attempt, startedAt: r.startedAt, finishedAt: r.finishedAt, durationMs: r.durationMs, counts: r.counts, errorSummary: r.errorSummary };

/**
 * Called by the scheduled GitHub Action. Starts the run in the background and answers 202 at once (the
 * free instance may need a while); GET the run to see how it ended.
 */
export function internalRouter(job: PersonalizationJob, secret: string) {
  const r = Router();
  r.use("/internal", requireSecret(secret));
  r.post("/internal/personalization/run", (req, res, next) => {
    const body = RunBody.safeParse(req.body ?? {});
    if (!body.success) return res.status(400).json({ error: { code: "validation_error", message: "date must be YYYY-MM-DD" } });
    const started = job.run(body.data);
    started.catch((err) => console.error("[personalization] run crashed:", (err as Error)?.name));
    // Give it a moment so an immediate skip (already done / locked) is reported directly.
    Promise.race([started, new Promise((r) => setTimeout(() => r(null), 1500))]).then((out) =>
      out ? res.status(200).json({ outcome: out }) : res.status(202).json({ outcome: { status: "started" } }),
    ).catch(next); // e.g. the database is down: answer 500 (an unhandled rejection would stop the server)
  });
  r.get("/internal/metrics", (_req, res) => res.json(metrics.snapshot()));
  r.get("/internal/personalization/runs/latest", (_req, res, next) => {
    job.latest().then((run) => res.json({ run: view(run) })).catch(next);
  });
  return r;
}
