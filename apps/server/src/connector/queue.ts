import { randomUUID } from "node:crypto";
import { LlmError, type LlmProvider, type LlmRequest, type LlmResult } from "../llm/types.js";

/**
 * Reply queue for a Claude session connected through the MCP connector (src/connector/mcp.ts).
 *
 * When the app needs a reply, `generate` puts the prompt in this in-memory queue and waits. The session
 * long-polls `next()` for jobs, writes the reply, and calls `submit()`. One server instance, so memory is
 * enough: a restart drops pending jobs, and their callers fall back to Gemini.
 *
 * If no session has polled recently, `generate` fails at once (no waiting), so the fallback answers fast.
 */
export interface ConnectorJob {
  id: string;
  system: string;
  messages: LlmRequest["messages"];
  createdAt: Date;
  /** Set when a session took it; the job goes back to the queue if not answered within the lease. */
  leasedUntil: Date | null;
}

interface Pending {
  job: ConnectorJob;
  resolve: (r: LlmResult) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface ConnectorOptions {
  /** How long a caller waits for the session's reply before falling back. */
  replyTimeoutMs?: number;
  /** A session counts as online if it polled within this window. */
  onlineWindowMs?: number;
  /** A claimed job is offered again if not answered within this lease. */
  leaseMs?: number;
  clock?: () => number;
}

export const CONNECTOR_MODEL = "claude-session";

export function connectorQueue(opts: ConnectorOptions = {}) {
  const replyTimeoutMs = opts.replyTimeoutMs ?? 90_000;
  const onlineWindowMs = opts.onlineWindowMs ?? 90_000;
  const leaseMs = opts.leaseMs ?? 60_000;
  const now = opts.clock ?? Date.now;

  const pending = new Map<string, Pending>();
  const waiters = new Set<() => void>();
  let lastPollAt = 0;
  const stats = { answered: 0, timedOut: 0, skippedOffline: 0 };

  const wake = () => {
    for (const w of [...waiters]) w();
  };
  const available = () =>
    [...pending.values()].filter((p) => !p.job.leasedUntil || p.job.leasedUntil.getTime() <= now()).map((p) => p.job);

  const provider: LlmProvider = {
    name: "claude-connector",
    generate(req: LlmRequest): Promise<LlmResult> {
      if (now() - lastPollAt > onlineWindowMs) {
        stats.skippedOffline++;
        return Promise.reject(new LlmError("provider_error", "No Claude session connected", false, "connector offline"));
      }
      return new Promise<LlmResult>((resolve, reject) => {
        const job: ConnectorJob = { id: randomUUID(), system: req.system, messages: req.messages, createdAt: new Date(now()), leasedUntil: null };
        const timer = setTimeout(() => {
          pending.delete(job.id);
          stats.timedOut++;
          reject(new LlmError("timeout", "Claude session didn't reply in time", false, "connector timeout"));
        }, replyTimeoutMs);
        timer.unref?.();
        pending.set(job.id, { job, resolve, reject, timer });
        wake();
      });
    },
  };

  return {
    provider,

    /** Session side: jobs waiting for a reply (leased to the caller). Waits up to waitMs for one to arrive. */
    async next(opts: { max?: number; waitMs?: number } = {}): Promise<ConnectorJob[]> {
      lastPollAt = now();
      const take = () => {
        const jobs = available().slice(0, opts.max ?? 5);
        for (const j of jobs) j.leasedUntil = new Date(now() + leaseMs);
        return jobs;
      };
      let jobs = take();
      if (jobs.length || !opts.waitMs) return jobs;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(t);
          waiters.delete(done);
          resolve();
        };
        const t = setTimeout(done, opts.waitMs);
        waiters.add(done);
      });
      lastPollAt = now();
      jobs = take();
      return jobs;
    },

    /**
     * Trigger side: waits until at least one job is available (without taking it) or waitMs passes, and
     * returns how many are waiting. A script holding this open keeps the session "online" at no LLM cost;
     * when it returns a count above 0 the session wakes and calls next().
     */
    async waitForWork(waitMs: number): Promise<number> {
      lastPollAt = now();
      if (available().length) return available().length;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(t);
          waiters.delete(done);
          resolve();
        };
        const t = setTimeout(done, waitMs);
        waiters.add(done);
      });
      lastPollAt = now();
      return available().length;
    },

    /** Session side: the reply for a job. False if the job is unknown or already timed out. */
    submit(jobId: string, text: string, model = CONNECTOR_MODEL): boolean {
      const p = pending.get(jobId);
      if (!p) return false;
      clearTimeout(p.timer);
      pending.delete(jobId);
      stats.answered++;
      p.resolve({ text, model });
      return true;
    },

    status() {
      const online = now() - lastPollAt <= onlineWindowMs;
      return {
        online,
        lastPollAt: lastPollAt ? new Date(lastPollAt).toISOString() : null,
        pending: pending.size,
        ...stats,
      };
    },
  };
}

export type ConnectorQueue = ReturnType<typeof connectorQueue>;
