import { Redis } from "ioredis";
import { cacheKeys } from "./keys.js";

/**
 * Cache/session layer (brief §8). Postgres is the source of truth; nothing here is ever the only copy.
 * Every method swallows Redis errors and returns "miss", so a Redis outage only costs latency.
 */

export interface CachedMessage {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  content: string;
  /** ISO timestamp */
  createdAt: string;
}

export interface CacheConfig {
  prefix: string;
  recentMax: number;
  recentTtlS: number;
  sessionTtlS: number;
  profileTtlS: number;
  behaviourTtlS: number;
  responseTtlS: number;
}

export const DEFAULT_CACHE_CONFIG: CacheConfig = {
  prefix: "sf:",
  recentMax: 50,
  recentTtlS: 24 * 3600,
  sessionTtlS: 2 * 3600,
  profileTtlS: 3600,
  behaviourTtlS: 3600,
  responseTtlS: 3600,
};

export type CacheStatus = "ok" | "down" | "disabled";

export interface Cache {
  readonly status: () => CacheStatus;
  /** Recent messages of the conversation, oldest first; null on miss or error. */
  getRecent(userId: string, conversationId: string): Promise<CachedMessage[] | null>;
  /** Current write version, read before loading Postgres for fillRecent. */
  recentVersion(userId: string): Promise<string | null>;
  /** Fills the recent list from a Postgres snapshot, unless a write happened since `version`. */
  fillRecent(userId: string, version: string | null, messages: CachedMessage[]): Promise<void>;
  /** Call after the message is committed to Postgres. */
  appendRecent(userId: string, message: CachedMessage): Promise<void>;
  getJson<T>(key: string): Promise<T | null>;
  setJson(key: string, value: unknown, ttlS: number): Promise<void>;
  del(...keys: string[]): Promise<void>;
  /** Deletion propagation: drop every per-user key. */
  forgetUser(userId: string): Promise<void>;
  readonly keys: ReturnType<typeof cacheKeys>;
  readonly config: CacheConfig;
  close(): Promise<void>;
}

/** Orders by time, drops duplicates (by id) and entries from another conversation. */
export function normalizeRecent(entries: CachedMessage[], conversationId: string, max: number): CachedMessage[] {
  const byId = new Map<string, { m: CachedMessage; i: number }>();
  entries.forEach((m, i) => {
    if (m && typeof m.content === "string" && m.conversationId === conversationId && (m.role === "user" || m.role === "assistant") && !byId.has(m.id)) {
      byId.set(m.id, { m, i });
    }
  });
  return [...byId.values()]
    .sort((a, b) => Date.parse(a.m.createdAt) - Date.parse(b.m.createdAt) || a.i - b.i)
    .map((x) => x.m)
    .slice(-max);
}

/** Used when REDIS_URL isn't set: every read is a miss. */
export function noCache(config: CacheConfig = DEFAULT_CACHE_CONFIG): Cache {
  return {
    status: () => "disabled",
    getRecent: async () => null,
    recentVersion: async () => null,
    fillRecent: async () => {},
    appendRecent: async () => {},
    getJson: async () => null,
    setJson: async () => {},
    del: async () => {},
    forgetUser: async () => {},
    keys: cacheKeys(config.prefix),
    config,
    close: async () => {},
  };
}

// Fill only if no write happened since the caller read the version (compare-and-set).
const FILL_LUA = `
local v = redis.call('GET', KEYS[2])
if (v or '0') ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1])
for i = 3, #ARGV do redis.call('RPUSH', KEYS[1], ARGV[i]) end
redis.call('EXPIRE', KEYS[1], ARGV[2])
return 1`;

// Bump the version (invalidates in-flight fills) and append only to an existing list.
const APPEND_LUA = `
redis.call('INCR', KEYS[2])
redis.call('EXPIRE', KEYS[2], ARGV[3])
if redis.call('EXISTS', KEYS[1]) == 1 then
  redis.call('RPUSH', KEYS[1], ARGV[1])
  redis.call('LTRIM', KEYS[1], -tonumber(ARGV[2]), -1)
  redis.call('EXPIRE', KEYS[1], ARGV[3])
end
return 1`;

export function redisCache(url: string, config: CacheConfig = DEFAULT_CACHE_CONFIG, opts: { commandTimeoutMs?: number } = {}): Cache {
  const client = new Redis(url, {
    lazyConnect: false,
    // Fail fast instead of queueing while disconnected, so requests fall back to Postgres at once.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    connectTimeout: 2_000,
    commandTimeout: opts.commandTimeoutMs ?? 500,
    retryStrategy: (times) => Math.min(times * 500, 10_000),
  });
  let lastLogged: CacheStatus | null = null;
  const log = (s: CacheStatus, detail = "") => {
    if (s === lastLogged) return;
    lastLogged = s;
    // No keys or values in logs: they contain user ids and message content.
    console[s === "ok" ? "info" : "warn"](`[cache] redis ${s}${detail ? `: ${detail}` : ""}`);
  };
  client.on("ready", () => log("ok"));
  client.on("error", (err) => log("down", (err as Error).name));
  client.on("end", () => log("down", "connection closed"));

  const keys = cacheKeys(config.prefix);
  const safe = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    if (client.status !== "ready") return fallback;
    try {
      return await fn();
    } catch (err) {
      log("down", (err as Error).name);
      return fallback;
    }
  };
  const parse = (s: string): CachedMessage | null => {
    try {
      return JSON.parse(s) as CachedMessage;
    } catch {
      return null;
    }
  };

  return {
    status: () => (client.status === "ready" ? "ok" : "down"),
    keys,
    config,

    getRecent: (userId, conversationId) =>
      safe(async () => {
        const raw = await client.lrange(keys.recent(userId), 0, -1);
        if (!raw.length) return null;
        return normalizeRecent(raw.map(parse).filter((m): m is CachedMessage => m !== null), conversationId, config.recentMax);
      }, null),

    recentVersion: (userId) => safe(async () => (await client.get(keys.recentVersion(userId))) ?? "0", null),

    fillRecent: (userId, version, messages) =>
      safe(async () => {
        if (version === null || !messages.length) return;
        const items = messages.slice(-config.recentMax).map((m) => JSON.stringify(m));
        await client.eval(FILL_LUA, 2, keys.recent(userId), keys.recentVersion(userId), version, String(config.recentTtlS), ...items);
      }, undefined),

    appendRecent: (userId, message) =>
      safe(async () => {
        await client.eval(
          APPEND_LUA,
          2,
          keys.recent(userId),
          keys.recentVersion(userId),
          JSON.stringify(message),
          String(config.recentMax),
          String(config.recentTtlS),
        );
      }, undefined),

    getJson: <T>(key: string) =>
      safe(async () => {
        const s = await client.get(key);
        return s === null ? null : (JSON.parse(s) as T);
      }, null),

    setJson: (key, value, ttlS) => safe(async () => void (await client.set(key, JSON.stringify(value), "EX", ttlS)), undefined),

    del: (...ks) => safe(async () => void (ks.length && (await client.del(...ks))), undefined),

    forgetUser: (userId) => safe(async () => void (await client.del(...keys.allForUser(userId))), undefined),

    async close() {
      client.disconnect();
    },
  };
}

export function createCache(url: string | undefined, config: CacheConfig): Cache {
  return url ? redisCache(url, config) : noCache(config);
}
