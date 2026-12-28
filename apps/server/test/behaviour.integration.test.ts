import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import { DEFAULT_CACHE_CONFIG, redisCache, type Cache } from "../src/cache/cache.js";
import { rulesController } from "../src/behaviour/rules.js";
import type { BehaviourController } from "../src/behaviour/controller.js";
import { FakeProvider, makeApp, prisma, resetDb, signUp } from "./helpers.js";
import { TEST_REDIS_URL } from "./test-db.js";

const llm = new FakeProvider();
const config = { ...DEFAULT_CACHE_CONFIG, prefix: "btest:" };
const redis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: 1 });
const caches: Cache[] = [];

beforeEach(async () => {
  await resetDb();
  llm.calls = [];
  llm.queue = [];
  const keys = await redis.keys("btest:*");
  if (keys.length) await redis.del(...keys);
});
afterAll(async () => {
  await Promise.all(caches.map((c) => c.close()));
  await redis.quit();
});

async function setup(opts: Parameters<typeof makeApp>[1] = {}) {
  const app = makeApp(llm, opts);
  const alice = await signUp(app, "alice");
  const convoId = (await alice.post("/conversations")).body.conversation.id as string;
  const send = async (content: string) => {
    llm.queue.push(`re: ${content.length}`);
    const res = await alice.post(`/conversations/${convoId}/messages`).send({ content });
    expect(res.status).toBe(201);
    return { system: llm.calls.at(-1)!.system, reply: res.body };
  };
  const lastBehaviour = async () =>
    (await prisma.message.findFirst({ where: { conversationId: convoId, role: "assistant" }, orderBy: { createdAt: "desc" } }))!.behaviour as Record<string, any>;
  return { app, alice, convoId, send, lastBehaviour };
}

describe("behaviour in chat (§12-G)", () => {
  it("G1: a Hinglish message gets a behaviour section in the prompt and stored signals", async () => {
    const { send, lastBehaviour } = await setup();
    const { system } = await send("yaar aaj interview mein fail ho gaya, bahut bura lag raha hai");
    expect(system).toMatch(/## Behaviour for this reply/);
    expect(system).toMatch(/Primary aim: (emotional_support|comfort)/);
    expect(system).toMatch(/Suggested tone for this reply: concerned/);
    const b = await lastBehaviour();
    expect(b).toMatchObject({ model_version: "behaviour-rules-v1", controller: "rules", profile_version: 0 });
    expect(["emotional_support", "comfort"]).toContain(b.response_intent);
    expect(JSON.stringify(b)).not.toMatch(/interview/);
  });

  it("asking for space (Hinglish) → no questions, gentle tone", async () => {
    const { send, lastBehaviour } = await setup();
    const { system } = await send("mujhe kuch din akela chhod do please");
    expect(system).toMatch(/Must: .*question/i);
    expect(system).toMatch(/Suggested tone for this reply: gentle/);
    expect((await lastBehaviour()).applied).toContain("requested_space");
  });

  it("G6: low-confidence controller output → conservative fallback", async () => {
    const low: BehaviourController = {
      name: "remote",
      predict: async (i) => ({ ...rulesController(i), model_version: "behaviour-v0-test", confidence: 0.2, teasing: 0.9, romance: 0.9 }),
    };
    const { send, lastBehaviour } = await setup({ behaviour: low });
    await send("hmm ok");
    expect(await lastBehaviour()).toMatchObject({ fallback: true, controller: "remote", model_version: "behaviour-v0-test" });
    expect((await lastBehaviour()).applied).toContain("low_confidence");
  });
});

describe("behaviour profile API", () => {
  it("updates, versions, logs changes, and reaches the prompt", async () => {
    const { alice, send, lastBehaviour } = await setup();
    expect((await alice.get("/me/behaviour-profile")).body.profile).toMatchObject({ version: 0, preferences: { language: "auto" } });
    const put = await alice.put("/me/behaviour-profile").send({ language: "hinglish", responseLength: "short" });
    expect(put.status).toBe(200);
    expect(put.body.profile).toMatchObject({ version: 1, preferences: { language: "hinglish", responseLength: "short" } });
    expect(put.body.profile.evidence.language).toMatchObject({ userConfirmed: true, source: "user_settings" });
    // Same values again: no new version.
    expect((await alice.put("/me/behaviour-profile").send({ language: "hinglish" })).body.profile.version).toBe(1);
    const changes = (await alice.get("/me/behaviour-profile/changes")).body.changes;
    expect(changes.map((c: any) => c.field).sort()).toEqual(["language", "responseLength"]);

    const { system } = await send("kya chal raha hai");
    expect(system).toMatch(/Hinglish written in Roman script/);
    expect(system).toMatch(/1-2 sentences/);
    expect((await lastBehaviour()).profile_version).toBe(1);
  });

  it("rejects invalid updates", async () => {
    const { alice } = await setup();
    expect((await alice.put("/me/behaviour-profile").send({ language: "french" })).status).toBe(400);
    expect((await alice.put("/me/behaviour-profile").send({ humour: 3 })).status).toBe(400);
  });

  it("feedback adjusts the profile; other users' messages are 404", async () => {
    const { app, alice, send, convoId } = await setup();
    await send("hi");
    const msg = await prisma.message.findFirst({ where: { conversationId: convoId, role: "assistant" } });
    const fb = await alice.post("/me/feedback").send({ kind: "too_long", messageId: msg!.id });
    expect(fb.status).toBe(201);
    expect((await alice.get("/me/behaviour-profile")).body.profile.preferences.responseLength).toBe("short");
    expect(await prisma.userFeedbackEvent.count()).toBe(1);

    const bob = await signUp(app, "bob");
    expect((await bob.post("/me/feedback").send({ kind: "thumbs_up", messageId: msg!.id })).status).toBe(404);
  });

  it("G3: a profile update is never served stale from Redis", async () => {
    const cache = redisCache(TEST_REDIS_URL, config);
    caches.push(cache);
    const { alice, send } = await setup({ cache });
    await send("hello"); // warms the cache with version 0
    expect(await redis.exists(`btest:user:${alice.userId}:behaviour`)).toBe(1);
    await alice.put("/me/behaviour-profile").send({ language: "hindi" });
    const { system } = await send("aur batao");
    expect(system).toMatch(/Devanagari/);
  });

  it("account deletion removes profile, change logs and feedback", async () => {
    const { alice } = await setup();
    await alice.put("/me/behaviour-profile").send({ romance: "off" });
    await alice.post("/me/feedback").send({ kind: "thumbs_up" });
    expect((await alice.del("/auth/me")).status).toBe(204);
    expect(await prisma.userBehaviorProfile.count()).toBe(0);
    expect(await prisma.profileChangeLog.count()).toBe(0);
    expect(await prisma.userFeedbackEvent.count()).toBe(0);
  });
});

describe("missing or damaged personality data", () => {
  const store = (userId: string, preferences: unknown, evidence: unknown = {}) =>
    prisma.userBehaviorProfile.create({ data: { userId, version: 3, preferences: preferences as never, evidence: evidence as never } });

  it("one null setting doesn't reset the others (romance stays off)", async () => {
    const { alice, send } = await setup();
    await store(alice.userId, { language: "hindi", romance: "off", humour: null, responseLength: "huge" });
    const { profile } = (await alice.get("/me/behaviour-profile")).body;
    expect(profile).toMatchObject({ version: 3, preferences: { language: "hindi", romance: "off", humour: 0.5, responseLength: "medium" } });
    const { system } = await send("kya chal raha hai");
    expect(system).toMatch(/no flirting or romance/);
  });

  it("updating a damaged profile repairs it", async () => {
    const { alice } = await setup();
    await store(alice.userId, { romance: "off", humour: null }, { romance: null, humour: "x" });
    expect((await alice.post("/me/feedback").send({ kind: "too_long" })).status).toBe(201);
    const row = await prisma.userBehaviorProfile.findUniqueOrThrow({ where: { userId: alice.userId } });
    expect(row.preferences).toEqual({ language: "auto", responseLength: "short", humour: 0.5, romance: "off" });
    expect(Object.keys(row.evidence as object)).toEqual(["responseLength"]);
  });

  it("a damaged cache entry is ignored and read again from Postgres", async () => {
    const cache = redisCache(TEST_REDIS_URL, config);
    caches.push(cache);
    const { alice, send } = await setup({ cache });
    await send("hi"); // connection is up
    await store(alice.userId, { romance: "off" });
    for (const profile of [null, {}, { version: 1, preferences: null, evidence: {} }]) {
      await redis.set(`btest:user:${alice.userId}:behaviour`, JSON.stringify({ v: 1, userId: alice.userId, profile }));
      expect((await send("kya chal raha hai")).system).toMatch(/no flirting or romance/);
    }
  });

  it("a controller that throws or returns nothing usable never blocks the reply", async () => {
    const bad: Array<BehaviourController["predict"]> = [
      async () => { throw new Error("model crashed"); },
      async () => null as never,
      async (i) => ({ ...rulesController(i), user_emotion: null, romance: Number.NaN }) as never,
    ];
    for (const predict of bad) {
      await resetDb();
      const { send, lastBehaviour } = await setup({ behaviour: { name: "remote", predict } });
      const { system } = await send("yaar aaj interview mein fail ho gaya");
      expect(system).toMatch(/## Behaviour for this reply/);
      expect(await lastBehaviour()).toMatchObject({ model_version: "behaviour-rules-v1", controller: "rules" });
    }
  });

  it("an unknown timezone never blocks the reply", async () => {
    const { alice, send } = await setup();
    await prisma.user.update({ where: { id: alice.userId }, data: { timezone: "Mars/Base" } });
    await send("hi");
  });
});
