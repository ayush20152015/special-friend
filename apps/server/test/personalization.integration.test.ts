import { PrismaClient } from "@prisma/client";
/** Nightly personalization job (brief §11, §12-E, §12-G4). */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { Redis } from "ioredis";
import { DEFAULT_CACHE_CONFIG, redisCache, type Cache } from "../src/cache/cache.js";
import { chatService } from "../src/chat/service.js";
import { CHARACTER_ID } from "../src/character/profile.js";
import { createApp } from "../src/app.js";
import { LlmError } from "../src/llm/index.js";
import { istDate, JOB_LOCK_KEY, personalizationJob } from "../src/personalization/job.js";
import { FakeProvider, makeApp, prisma, resetDb, signUp } from "./helpers.js";
import { TEST_DATABASE_URL, TEST_REDIS_URL } from "./test-db.js";

const llm = new FakeProvider();
const redis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: 1 });
const caches: Cache[] = [];
const T = (s: string) => new Date(`2026-12-1${s}Z`);
const lassi = JSON.stringify([{ text: "Loves mango lassi", category: "preference", confidence: 0.9, evidence: 0 }]);

let now = T("2T18:30:00");
const job = (over: Partial<Parameters<typeof personalizationJob>[0]> = {}) => {
  const chat = chatService({ prisma, llm, historyTurns: 20, retryBackoffMs: 0, cache: over.cache });
  return personalizationJob({ prisma, llm, candidates: chat.candidates, clock: () => now, backoffMs: 0, ...over });
};

async function user(name: string, messages: Array<[string, Date]>, personalization = true) {
  const u = await signUp(makeApp(llm), name);
  await prisma.user.update({ where: { id: u.userId }, data: { personalizationEnabled: personalization } });
  const convo = await prisma.conversation.create({ data: { userId: u.userId, characterId: CHARACTER_ID } });
  for (const [content, createdAt] of messages) await prisma.message.create({ data: { conversationId: convo.id, role: "user", content, createdAt } });
  return u;
}

beforeEach(async () => {
  await resetDb();
  await prisma.personalizationRun.deleteMany();
  llm.calls = [];
  llm.queue = [];
  now = T("2T18:30:00");
  const keys = await redis.keys("ptest:*");
  if (keys.length) await redis.del(...keys);
});
afterAll(async () => {
  await Promise.all(caches.map((c) => c.close()));
  await redis.quit();
});

describe("schedule", () => {
  it("00:00 IST is 18:30 UTC the previous day", () => {
    expect(istDate(new Date("2026-12-12T18:30:00Z"))).toBe("2026-12-13");
    expect(istDate(new Date("2026-12-12T18:29:59Z"))).toBe("2026-12-12");
  });
});

describe("nightly personalization job", () => {
  it("no eligible data → successful no-op, and the LLM isn't called", async () => {
    await user("quiet", [["hi", T("2T10:00:00")]], false);
    const out = await job().run();
    expect(out).toMatchObject({ status: "succeeded", runDate: "2026-12-13", counts: { usersEligible: 0 } });
    expect(llm.calls.length).toBe(0);
  });

  it("selects only records after the watermark", async () => {
    const a = await user("alice", [["mango lassi is the best", T("2T10:00:00")]]);
    llm.queue.push(lassi);
    expect(await job().run()).toMatchObject({ status: "succeeded", counts: { usersEligible: 1, candidatesCreated: 1 } });

    // Next night: only the new message is read.
    now = T("3T18:30:00");
    const convo = await prisma.conversation.findFirstOrThrow({ where: { userId: a.userId } });
    await prisma.message.create({ data: { conversationId: convo.id, role: "user", content: "I play cricket on Sundays", createdAt: T("3T09:00:00") } });
    llm.queue.push("[]");
    expect(await job().run()).toMatchObject({ status: "succeeded", runDate: "2026-12-14", counts: { usersEligible: 1 } });
    const prompt = llm.calls.at(-1)!.messages.map((m) => m.content).join(" ");
    expect(prompt).toContain("cricket");
    expect(prompt).not.toContain("mango");

    // A third night with nothing new: no LLM call.
    now = T("4T18:30:00");
    const before = llm.calls.length;
    expect(await job().run()).toMatchObject({ status: "succeeded", counts: { usersEligible: 0 } });
    expect(llm.calls.length).toBe(before);
  });

  it("running twice for the same date is a no-op (G4: profile and candidates unchanged)", async () => {
    const a = await user("alice", [["mango lassi is the best", T("2T10:00:00")]]);
    await prisma.userBehaviorProfile.create({ data: { userId: a.userId, version: 2, preferences: { language: "hindi", responseLength: "short", humour: 0.5, romance: "off" } } });
    llm.queue.push(lassi, lassi);
    const first = await job().run();
    const second = await job().run();
    expect(first.status).toBe("succeeded");
    expect(second).toMatchObject({ status: "skipped", reason: "already_succeeded" });
    expect(await prisma.userMemoryCandidate.count()).toBe(1);
    expect(await prisma.userMemory.count()).toBe(0); // never promoted
    expect(await prisma.personalizationRun.count()).toBe(1);
    expect(await prisma.userBehaviorProfile.findUniqueOrThrow({ where: { userId: a.userId } })).toMatchObject({ version: 2 });
  });

  it("re-extracting the same window doesn't duplicate candidates", async () => {
    await user("alice", [["mango lassi is the best", T("2T10:00:00")]]);
    llm.queue.push(lassi, lassi);
    await job().run({ date: "2026-12-13" });
    await prisma.personalizationRun.updateMany({ data: { status: "failed" } }); // pretend it failed: same window again
    await job().run({ date: "2026-12-13" });
    expect(await prisma.userMemoryCandidate.count()).toBe(1);
  });

  it("the lock prevents overlapping runs", async () => {
    await user("alice", [["mango lassi is the best", T("2T10:00:00")]]);
    // Another process (its own single connection) holds the lock.
    const other = new PrismaClient({ datasources: { db: { url: `${TEST_DATABASE_URL}${TEST_DATABASE_URL.includes("?") ? "&" : "?"}connection_limit=1` } } });
    await other.$executeRaw`SELECT pg_advisory_lock(${JOB_LOCK_KEY})`;
    try {
      expect(await job().run()).toMatchObject({ status: "skipped", reason: "locked" });
    } finally {
      await other.$executeRaw`SELECT pg_advisory_unlock(${JOB_LOCK_KEY})`;
      await other.$disconnect();
    }
    expect(await prisma.personalizationRun.count()).toBe(0);
    // A recent run still "running" also blocks.
    await prisma.personalizationRun.create({ data: { runDate: "2026-12-12", idempotencyKey: "nightly:2026-12-12", status: "running", startedAt: new Date(now.getTime() - 60_000), watermarkTo: now } });
    expect(await job().run()).toMatchObject({ status: "skipped", reason: "locked" });
  });

  it("transient errors are retried; a lasting failure fails the run and keeps the watermark", async () => {
    await user("alice", [["mango lassi is the best", T("2T10:00:00")]]);
    llm.queue.push(new LlmError("rate_limited", "x", true), lassi);
    const ok = await job().run();
    expect(ok).toMatchObject({ status: "succeeded", counts: { retries: 1, candidatesCreated: 1 } });

    // Next night fails every attempt.
    now = T("3T18:30:00");
    const convo = await prisma.conversation.findFirstOrThrow();
    await prisma.message.create({ data: { conversationId: convo.id, role: "user", content: "new stuff", createdAt: T("3T09:00:00") } });
    for (let i = 0; i < 3; i++) llm.queue.push(new LlmError("timeout", "x", true));
    const bad = await job().run();
    expect(bad).toMatchObject({ status: "failed", errorSummary: "llm_timeout x1", counts: { usersFailed: 1, retries: 2 } });

    // The retry run reads the same window (watermark didn't move) and succeeds.
    now = T("3T19:00:00");
    llm.queue.push("[]");
    const retry = await job().run({ date: "2026-12-14" });
    expect(retry.status).toBe("succeeded");
    const run = await prisma.personalizationRun.findUniqueOrThrow({ where: { idempotencyKey: "nightly:2026-12-14" } });
    expect(run).toMatchObject({ attempt: 2, watermarkFrom: T("2T18:30:00") });
  });

  it("success invalidates cached profiles", async () => {
    const cache = redisCache(TEST_REDIS_URL, { ...DEFAULT_CACHE_CONFIG, prefix: "ptest:" });
    caches.push(cache);
    const a = await user("alice", [["mango lassi is the best", T("2T10:00:00")]]);
    await redis.set(`ptest:user:${a.userId}:behaviour`, "{}");
    await redis.set(`ptest:user:${a.userId}:profile_cache`, "{}");
    llm.queue.push(lassi);
    expect(await job({ cache }).run()).toMatchObject({ status: "succeeded", counts: { cacheInvalidated: 1 } });
    expect(await redis.exists(`ptest:user:${a.userId}:behaviour`, `ptest:user:${a.userId}:profile_cache`)).toBe(0);
  });

  it("run metadata holds no private content", async () => {
    await user("alice", [["my secret is mango lassi", T("2T10:00:00")]]);
    llm.queue.push(lassi);
    await job().run();
    expect(JSON.stringify(await prisma.personalizationRun.findMany())).not.toMatch(/mango|secret|lassi/i);
  });
});

describe("internal endpoint", () => {
  const secret = "j".repeat(40);
  const app = () => createApp({ checkDb: async () => true, personalization: { job: job(), secret } });

  it("requires the bearer secret", async () => {
    expect((await request(app()).post("/internal/personalization/run")).status).toBe(401);
    expect((await request(app()).post("/internal/personalization/run").set("Authorization", "Bearer wrong")).status).toBe(401);
  });

  it("runs, reports, and validates the date", async () => {
    const res = await request(app()).post("/internal/personalization/run").set("Authorization", `Bearer ${secret}`).send({});
    expect(res.status).toBe(200);
    expect(res.body.outcome).toMatchObject({ status: "succeeded", runDate: "2026-12-13" });
    const latest = await request(app()).get("/internal/personalization/runs/latest").set("Authorization", `Bearer ${secret}`);
    expect(latest.body.run).toMatchObject({ status: "succeeded", runDate: "2026-12-13" });
    expect((await request(app()).post("/internal/personalization/run").set("Authorization", `Bearer ${secret}`).send({ date: "13-12-2026" })).status).toBe(400);
  });

  it("a database failure answers 500 instead of crashing the server", async () => {
    const boom = async () => { throw new Error("db down"); };
    const broken = createApp({ checkDb: async () => true, personalization: { job: { run: boom, latest: boom, get: boom } as never, secret } });
    const crashes: unknown[] = [];
    const onCrash = (e: unknown) => crashes.push(e);
    process.on("unhandledRejection", onCrash);
    try {
      for (const req of [request(broken).post("/internal/personalization/run"), request(broken).get("/internal/personalization/runs/latest")]) {
        expect((await req.set("Authorization", `Bearer ${secret}`).timeout(1000)).status).toBe(500);
      }
      expect(crashes).toEqual([]);
    } finally {
      process.off("unhandledRejection", onCrash);
    }
  });
});
