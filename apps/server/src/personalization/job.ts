import type { PrismaClient } from "@prisma/client";
import type { Cache } from "../cache/cache.js";
import { noCache } from "../cache/cache.js";
import type { EmbeddingProvider } from "../embeddings/types.js";
import { vectorStore } from "../embeddings/store.js";
import { LlmError, type LlmProvider } from "../llm/index.js";
import type { candidateService } from "../memory/candidates.js";

/**
 * Nightly personalization (brief §11). Scheduled for 00:00 Asia/Kolkata (18:30 UTC the day before).
 *
 * - One run per IST date (idempotency key); a succeeded date is never run twice, a failed one can be retried.
 * - No overlap: a transaction-scoped advisory lock guards claiming the run, and a recent "running" run blocks others.
 * - Incremental: only user messages in (last successful watermark, start of this run] are read.
 * - Only proposes memory candidates (never promotes them) and never changes user-confirmed profile fields.
 * - Transient errors are retried with backoff; if anything still fails the run is "failed" and the
 *   watermark doesn't move, so the next run covers the same window again (candidates are deduped).
 * - Records counts and error kinds only: never message text.
 */
export const JOB_LOCK_KEY = 74_110_501;
export const STALE_RUN_MS = 60 * 60_000;

export interface JobDeps {
  prisma: PrismaClient;
  llm: LlmProvider;
  candidates: ReturnType<typeof candidateService>;
  cache?: Cache;
  embedder?: EmbeddingProvider | null;
  clock?: () => Date;
  retries?: number;
  backoffMs?: number;
  /** Delete feedback events and clear per-message behaviour labels older than this. 0 = keep forever. */
  retentionDays?: number;
}

export type RunOutcome =
  | { status: "succeeded" | "failed"; runId: string; runDate: string; counts: RunCounts; errorSummary: string | null }
  | { status: "skipped"; reason: "already_succeeded" | "locked"; runDate: string; runId?: string };

export interface RunCounts {
  usersEligible: number;
  usersProcessed: number;
  usersFailed: number;
  candidatesCreated: number;
  feedbackEvents: number;
  embeddingsBackfilled: number;
  cacheInvalidated: number;
  retries: number;
  feedbackPruned: number;
  behaviourLabelsPruned: number;
}

/** The calendar date in Asia/Kolkata (YYYY-MM-DD). 18:30 UTC is already the next IST day. */
export function istDate(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

const transient = (err: unknown) =>
  (err instanceof LlmError && err.retryable) || /ECONNRESET|ETIMEDOUT|timeout|Connection/i.test((err as Error)?.message ?? "");

/** Error kind for the run report: never the message (which could quote content). */
const errorKind = (err: unknown) => (err instanceof LlmError ? `llm_${err.kind}` : ((err as Error)?.name ?? "Error"));

export function personalizationJob(deps: JobDeps) {
  const { prisma, llm, candidates } = deps;
  const cache = deps.cache ?? noCache();
  const clock = deps.clock ?? (() => new Date());
  const retries = deps.retries ?? 2;
  const backoffMs = deps.backoffMs ?? 2000;

  async function withRetry<T>(fn: () => Promise<T>, counts: RunCounts): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (!transient(err) || attempt >= retries) throw err;
        counts.retries++;
        await new Promise((r) => setTimeout(r, backoffMs * 2 ** attempt));
      }
    }
  }

  /** Claims the run for this date, or says why not. Serialized by an advisory lock. */
  async function claim(runDate: string, now: Date) {
    return prisma.$transaction(async (tx) => {
      const [{ locked }] = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(${JOB_LOCK_KEY}) AS locked`;
      if (!locked) return { skip: "locked" as const };
      const running = await tx.personalizationRun.findFirst({
        where: { status: "running", startedAt: { gt: new Date(now.getTime() - STALE_RUN_MS) } },
      });
      if (running) return { skip: "locked" as const, runId: running.id };
      const key = `nightly:${runDate}`;
      const existing = await tx.personalizationRun.findUnique({ where: { idempotencyKey: key } });
      if (existing?.status === "succeeded") return { skip: "already_succeeded" as const, runId: existing.id };

      const last = await tx.personalizationRun.findFirst({ where: { status: "succeeded" }, orderBy: { watermarkTo: "desc" } });
      const data = {
        status: "running",
        startedAt: now,
        finishedAt: null,
        durationMs: null,
        watermarkFrom: last?.watermarkTo ?? null,
        watermarkTo: now,
        counts: {},
        errorSummary: null,
      };
      const run = existing
        ? await tx.personalizationRun.update({ where: { id: existing.id }, data: { ...data, attempt: { increment: 1 } } })
        : await tx.personalizationRun.create({ data: { ...data, runDate, idempotencyKey: key } });
      return { run };
    });
  }

  return {
    async run(opts: { date?: string } = {}): Promise<RunOutcome> {
      const now = clock();
      const runDate = opts.date ?? istDate(now);
      const claimed = await claim(runDate, now);
      if (!("run" in claimed) || !claimed.run) return { status: "skipped", reason: claimed.skip!, runDate, runId: claimed.runId };
      const run = claimed.run;
      const from = run.watermarkFrom;
      const to = run.watermarkTo;
      const counts: RunCounts = {
        usersEligible: 0, usersProcessed: 0, usersFailed: 0, candidatesCreated: 0,
        feedbackEvents: 0, embeddingsBackfilled: 0, cacheInvalidated: 0, retries: 0,
        feedbackPruned: 0, behaviourLabelsPruned: 0,
      };
      const errors = new Map<string, number>();
      const fail = (err: unknown) => errors.set(errorKind(err), (errors.get(errorKind(err)) ?? 0) + 1);

      try {
        const window = { ...(from ? { gt: from } : {}), lte: to };
        const users = await prisma.user.findMany({
          where: { personalizationEnabled: true, conversations: { some: { messages: { some: { role: "user", createdAt: window } } } } },
          select: { id: true },
        });
        counts.usersEligible = users.length;

        for (const { id } of users) {
          try {
            const r = await withRetry(() => candidates.extractForUser(id, llm, { since: from ?? undefined, until: to }), counts);
            counts.candidatesCreated += r.created;
            counts.usersProcessed++;
          } catch (err) {
            counts.usersFailed++;
            fail(err);
          }
        }

        // Feedback is evidence only: it already adjusted the profile when the user gave it, and the job never
        // overrides what the user set. Counted here for the run report.
        counts.feedbackEvents = await prisma.userFeedbackEvent.count({ where: { createdAt: window } });

        if (deps.embedder) {
          try {
            const n = await withRetry(() => vectorStore(prisma).backfill(deps.embedder!), counts);
            counts.embeddingsBackfilled = n.lore + n.memories;
          } catch (err) {
            fail(err);
          }
        }

        // Retention: old feedback events and per-message behaviour labels aren't needed forever.
        if (deps.retentionDays && deps.retentionDays > 0) {
          const cutoff = new Date(to.getTime() - deps.retentionDays * 86_400_000);
          counts.feedbackPruned = (await prisma.userFeedbackEvent.deleteMany({ where: { createdAt: { lt: cutoff } } })).count;
          counts.behaviourLabelsPruned = await prisma.$executeRaw`UPDATE messages SET behaviour = NULL WHERE behaviour IS NOT NULL AND created_at < ${cutoff}`;
        }

        // Refresh cached profiles for everyone touched, so the next chat reads fresh data.
        const touched = new Set(users.map((u) => u.id));
        for (const id of touched) {
          await cache.del(cache.keys.profile(id), cache.keys.behaviour(id));
          counts.cacheInvalidated++;
        }
      } catch (err) {
        fail(err);
      }

      const status = errors.size ? "failed" : "succeeded";
      const errorSummary = errors.size ? [...errors].map(([k, n]) => `${k} x${n}`).join(", ") : null;
      const finished = clock();
      await prisma.personalizationRun.update({
        where: { id: run.id },
        data: { status, finishedAt: finished, durationMs: finished.getTime() - now.getTime(), counts: counts as never, errorSummary },
      });
      console.info(`[personalization] run=${run.id} date=${runDate} status=${status} counts=${JSON.stringify(counts)}${errorSummary ? ` errors=${errorSummary}` : ""}`);
      return { status, runId: run.id, runDate, counts, errorSummary };
    },

    latest: () => prisma.personalizationRun.findFirst({ orderBy: { startedAt: "desc" } }),
    get: (id: string) => prisma.personalizationRun.findUnique({ where: { id } }),
  };
}

export type PersonalizationJob = ReturnType<typeof personalizationJob>;
