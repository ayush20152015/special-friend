/**
 * Brief §12-D: Redis and database tests. Uses the real Redis from docker compose (DB 15) and,
 * for outages, a Redis URL with nothing listening.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { Redis } from "ioredis";
import { seedCharacter } from "../src/character/seed.js";
import { DEFAULT_CACHE_CONFIG, normalizeRecent, redisCache, type Cache, type CachedMessage } from "../src/cache/cache.js";
import { FakeProvider, makeApp, prisma, resetDb, signUp } from "./helpers.js";
import { TEST_REDIS_URL } from "./test-db.js";

const PREFIX = "test:";
const config = { ...DEFAULT_CACHE_CONFIG, prefix: PREFIX };
const redis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: 1 });
const llm = new FakeProvider();
const caches: Cache[] = [];

function makeCache(over: Partial<typeof config> = {}, url = TEST_REDIS_URL) {
  const c = redisCache(url, { ...config, ...over });
  caches.push(c);
  return c;
}

/** Waits until ioredis has connected (or definitely failed). */
async function settled(c: Cache, want: "ok" | "down", ms = 3000) {
  const start = Date.now();
  while (c.status() !== want && Date.now() - start < ms) await new Promise((r) => setTimeout(r, 25));
  expect(c.status()).toBe(want);
}

async function setup(cache: Cache) {
  const app = makeApp(llm, { cache });
  const alice = await signUp(app, "alice");
  const convoId = (await alice.post("/conversations")).body.conversation.id as string;
  const send = async (content: string, reply = `re: ${content}`) => {
    llm.queue.push(reply);
    const res = await alice.post(`/conversations/${convoId}/messages`).send({ content });
    expect(res.status).toBe(201);
    return llm.calls.at(-1)!;
  };
  return { app, alice, convoId, send };
}

const recentKey = (userId: string) => `${PREFIX}chat:${userId}:recent`;
const readList = async (userId: string) => (await redis.lrange(recentKey(userId), 0, -1)).map((s) => JSON.parse(s) as CachedMessage);
const dbCount = (convoId: string) => prisma.message.count({ where: { conversationId: convoId } });

beforeAll(async () => {
  await redis.ping();
});
beforeEach(async () => {
  await resetDb();
  await seedCharacter(prisma);
  await redis.flushdb();
  llm.queue = [];
  llm.calls = [];
});
afterEach(async () => {
  await Promise.all(caches.splice(0).map((c) => c.close()));
});
afterAll(async () => {
  redis.disconnect();
  await prisma.$disconnect();
});

describe("normalizeRecent", () => {
  const m = (id: string, at: string, conversationId = "c1", role: "user" | "assistant" = "user"): CachedMessage => ({
    id,
    conversationId,
    role,
    content: id,
    createdAt: at,
  });

  it("orders chronologically, drops duplicates and other conversations, keeps the newest N", () => {
    const out = normalizeRecent(
      [m("b", "2026-01-01T00:00:02Z"), m("a", "2026-01-01T00:00:01Z"), m("b", "2026-01-01T00:00:02Z"), m("x", "2026-01-01T00:00:03Z", "c2"), m("c", "2026-01-01T00:00:04Z")],
      "c1",
      2,
    );
    expect(out.map((x) => x.id)).toEqual(["b", "c"]);
  });
});

describe("recent-message cache", () => {
  it("persists to Postgres and warms Redis on write; later turns read from the cache", async () => {
    const cache = makeCache();
    await settled(cache, "ok");
    const { alice, convoId, send } = await setup(cache);
    await send("first message");
    // First turn was a miss: Postgres snapshot (with the user message) was filled, then the reply appended.
    expect((await readList(alice.userId)).map((m) => m.content)).toEqual(["first message", "re: first message"]);
    expect(await dbCount(convoId)).toBe(2);

    // Prove the next prompt comes from Redis: rewrite the cached copy (same ids) and look for it in the prompt.
    const list = await readList(alice.userId);
    await redis.lset(recentKey(alice.userId), 0, JSON.stringify({ ...list[0], content: "served from redis" }));
    const call = await send("second message");
    expect(call.messages[0]!.content).toBe("served from redis");
  });

  it("returns messages in chronological order even if entries arrive out of order", async () => {
    const cache = makeCache();
    await settled(cache, "ok");
    const { alice, send } = await setup(cache);
    await send("one");
    await send("two");
    const list = await readList(alice.userId);
    // Re-append the oldest entry at the end (as a racing writer might) and add a duplicate.
    await redis.rpush(recentKey(alice.userId), JSON.stringify(list[0]), JSON.stringify(list[1]));
    const call = await send("three");
    expect(call.messages.map((m) => m.content)).toEqual(["one", "re: one", "two", "re: two", "three"]);
  });

  it("falls back to Postgres on a cache miss and repopulates safely", async () => {
    const cache = makeCache();
    await settled(cache, "ok");
    const { alice, send } = await setup(cache);
    await send("one");
    await redis.del(recentKey(alice.userId));
    const call = await send("two");
    expect(call.messages.map((m) => m.content)).toEqual(["one", "re: one", "two"]);
    expect((await readList(alice.userId)).map((m) => m.content)).toEqual(["one", "re: one", "two", "re: two"]);
  });

  it("TTL expiry removes cache entries without touching durable history", async () => {
    const cache = makeCache({ recentTtlS: 1 });
    await settled(cache, "ok");
    const { alice, convoId, send } = await setup(cache);
    await send("one");
    expect(await redis.exists(recentKey(alice.userId))).toBe(1);
    await new Promise((r) => setTimeout(r, 1300));
    expect(await redis.exists(recentKey(alice.userId))).toBe(0);
    expect(await dbCount(convoId)).toBe(2);
    const call = await send("two");
    expect(call.messages.map((m) => m.content)).toEqual(["one", "re: one", "two"]);
  });

  it("never fills the cache with a Postgres snapshot older than a concurrent write", async () => {
    const cache = makeCache();
    await settled(cache, "ok");
    const msg = (id: string, at: string): CachedMessage => ({ id, conversationId: "c1", role: "user", content: id, createdAt: at });
    const version = await cache.recentVersion("u1"); // reader starts loading Postgres...
    await cache.appendRecent("u1", msg("new", "2026-01-01T00:00:02Z")); // ...a write lands (list absent: no-op, version bumped)
    await cache.fillRecent("u1", version, [msg("old", "2026-01-01T00:00:01Z")]); // stale snapshot
    expect(await cache.getRecent("u1", "c1")).toBeNull(); // rejected; next read goes to Postgres
  });

  it("keeps the list bounded", async () => {
    const cache = makeCache({ recentMax: 10 });
    await settled(cache, "ok");
    const { alice, send } = await setup(cache);
    for (let i = 0; i < 8; i++) await send(`m${i}`);
    expect((await redis.llen(recentKey(alice.userId)))).toBeLessThanOrEqual(10);
  });
});

describe("isolation between users", () => {
  it("one user's cached messages can't reach another user's prompt", async () => {
    const cache = makeCache();
    await settled(cache, "ok");
    const app = makeApp(llm, { cache });
    const alice = await signUp(app, "alice");
    const bob = await signUp(app, "bob");
    const aConvo = (await alice.post("/conversations")).body.conversation.id;
    const bConvo = (await bob.post("/conversations")).body.conversation.id;
    llm.queue.push("hi alice");
    await alice.post(`/conversations/${aConvo}/messages`).send({ content: "alice secret" });
    llm.queue.push("hi bob");
    await bob.post(`/conversations/${bConvo}/messages`).send({ content: "bob hello" });

    expect(JSON.stringify(await readList(bob.userId))).not.toContain("alice secret");
    // Even a poisoned entry from Alice's conversation in Bob's key is filtered out.
    const aliceEntry = (await readList(alice.userId))[0];
    await redis.rpush(recentKey(bob.userId), JSON.stringify(aliceEntry));
    llm.queue.push("ok");
    await bob.post(`/conversations/${bConvo}/messages`).send({ content: "bob again" });
    expect(llm.calls.at(-1)!.messages.map((m) => m.content).join(" ")).not.toContain("alice secret");
  });

  it("a cached profile belonging to another user is ignored", async () => {
    const cache = makeCache();
    await settled(cache, "ok");
    const app = makeApp(llm, { cache });
    const alice = await signUp(app, "alice");
    const bob = await signUp(app, "bob");
    await alice.put("/me/preferences").send({ timezone: "Europe/London" });
    await alice.get("/me/preferences"); // cache alice's
    const aliceCached = await redis.get(`${PREFIX}user:${alice.userId}:profile_cache`);
    await redis.set(`${PREFIX}user:${bob.userId}:profile_cache`, aliceCached!);
    expect((await bob.get("/me/preferences")).body.preferences.timezone).toBe("Asia/Kolkata");
  });
});

describe("profile cache invalidation", () => {
  it("caches preferences and invalidates them on update", async () => {
    const cache = makeCache();
    await settled(cache, "ok");
    const app = makeApp(llm, { cache });
    const alice = await signUp(app, "alice");
    const key = `${PREFIX}user:${alice.userId}:profile_cache`;
    await alice.get("/me/preferences");
    expect(await redis.exists(key)).toBe(1);
    expect(await redis.ttl(key)).toBeGreaterThan(0);
    await alice.put("/me/preferences").send({ notifications: { morningTime: "07:15" } });
    expect(await redis.exists(key)).toBe(0);
    expect((await alice.get("/me/preferences")).body.preferences.notifications.morningTime).toBe("07:15");
  });

  it("bypasses cached entries from an older schema version", async () => {
    const cache = makeCache();
    await settled(cache, "ok");
    const app = makeApp(llm, { cache });
    const alice = await signUp(app, "alice");
    const key = `${PREFIX}user:${alice.userId}:profile_cache`;
    await redis.set(key, JSON.stringify({ v: 0, userId: alice.userId, preferences: { timezone: "Stale/Zone" } }));
    expect((await alice.get("/me/preferences")).body.preferences.timezone).toBe("Asia/Kolkata");
  });
});

describe("Redis outage", () => {
  it("messages persist in Postgres when Redis is unreachable from the start", async () => {
    const cache = makeCache({}, "redis://127.0.0.1:6390"); // nothing listens here
    await settled(cache, "down");
    const { convoId, send } = await setup(cache);
    const started = Date.now();
    await send("one");
    const call = await send("two");
    expect(Date.now() - started).toBeLessThan(2000); // no waiting on Redis
    expect(call.messages.map((m) => m.content)).toEqual(["one", "re: one", "two"]);
    expect(await dbCount(convoId)).toBe(4);
  });

  it("degrades gracefully when Redis goes away mid-conversation", async () => {
    const cache = makeCache();
    await settled(cache, "ok");
    const { app, convoId, send } = await setup(cache);
    await send("before outage");
    await cache.close();
    await settled(cache, "down");
    const call = await send("during outage");
    expect(call.messages.map((m) => m.content)).toEqual(["before outage", "re: before outage", "during outage"]);
    expect(await dbCount(convoId)).toBe(4);
    const health = await request(app).get("/health");
    expect(health.status).toBe(200);
    expect(health.body.cache).toBe("down");
  });
});

describe("deletion propagation", () => {
  it("deleting the account removes the user's cache keys", async () => {
    const cache = makeCache();
    await settled(cache, "ok");
    const { alice, send } = await setup(cache);
    await send("hello");
    await alice.get("/me/preferences");
    expect(await redis.keys(`${PREFIX}*${alice.userId}*`)).not.toEqual([]);
    expect((await alice.del("/auth/me")).status).toBe(204);
    expect(await redis.keys(`${PREFIX}*${alice.userId}*`)).toEqual([]);
  });
});

describe("health", () => {
  it("reports the cache status without failing", async () => {
    const cache = makeCache();
    await settled(cache, "ok");
    const res = await request(makeApp(llm, { cache })).get("/health");
    expect(res.body).toMatchObject({ db: "ok", cache: "ok" });
  });
});
