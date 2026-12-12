/**
 * In-process counters and latency summaries for monitoring (brief Phase 6). Labels only: never user ids or
 * message content. Reset on restart; read them at GET /internal/metrics.
 */
type Timing = { count: number; totalMs: number; maxMs: number };

const counters = new Map<string, number>();
const timings = new Map<string, Timing>();
const startedAt = new Date();

export const metrics = {
  inc(name: string, by = 1) {
    counters.set(name, (counters.get(name) ?? 0) + by);
  },
  time(name: string, ms: number) {
    const t = timings.get(name) ?? { count: 0, totalMs: 0, maxMs: 0 };
    t.count++;
    t.totalMs += ms;
    t.maxMs = Math.max(t.maxMs, ms);
    timings.set(name, t);
  },
  snapshot() {
    const c = Object.fromEntries([...counters].sort());
    const rate = (num: string, den: string) => ((c[den] ?? 0) ? +((c[num] ?? 0) / c[den]).toFixed(3) : null);
    return {
      since: startedAt.toISOString(),
      counters: c,
      timings: Object.fromEntries([...timings].sort().map(([k, t]) => [k, { count: t.count, avgMs: Math.round(t.totalMs / t.count), maxMs: t.maxMs }])),
      rates: {
        llmErrorRate: rate("llm.error", "llm.request"),
        behaviourFallbackRate: rate("behaviour.fallback", "behaviour.predicted"),
      },
    };
  },
  reset() {
    counters.clear();
    timings.clear();
  },
};
