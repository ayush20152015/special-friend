import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { seedCharacter } from "../src/character/seed.js";
import { SUMMARY_EVERY } from "../src/memory/relationshipMemory.js";
import { FakeProvider, makeApp, prisma, resetDb, signUp } from "./helpers.js";

const llm = new FakeProvider();
const app = makeApp(llm);
let alice: Awaited<ReturnType<typeof signUp>>;
let bob: Awaited<ReturnType<typeof signUp>>;

beforeEach(async () => {
  await resetDb();
  await seedCharacter(prisma);
  llm.queue = [];
  llm.calls = [];
  alice = await signUp(app, "alice");
  bob = await signUp(app, "bob");
});
afterAll(() => prisma.$disconnect());

async function say(user: typeof alice, content: string, reply = "ok!") {
  const id = (await user.post("/conversations")).body.conversation.id;
  llm.queue.push(reply);
  const res = await user.post(`/conversations/${id}/messages`).send({ content });
  expect(res.status).toBe(201);
  return llm.calls.at(-1)!;
}

describe("character seeding", () => {
  it("seeds the lore canon idempotently", async () => {
    const n = await prisma.characterLore.count();
    await seedCharacter(prisma);
    expect(await prisma.characterLore.count()).toBe(n);
    expect(n).toBeGreaterThan(20);
  });
});

describe("user memory", () => {
  it("saves explicit 'remember' requests from chat and uses them in later prompts", async () => {
    await say(alice, "remember that my exam is on Friday");
    expect((await alice.get("/me/memories")).body.memories.map((m: any) => m.text)).toEqual(["my exam is on Friday"]);
    const call = await say(alice, "kal ka exam hai, nervous hoon");
    expect(call.system).toMatch(/Facts about THE USER[\s\S]*my exam is on Friday/);
  });

  it("works in Hinglish ('yaad rakhna ki ...')", async () => {
    await say(alice, "yaad rakhna ki mujhe paneer pasand hai");
    expect((await alice.get("/me/memories")).body.memories[0].text).toBe("mujhe paneer pasand hai");
  });

  it("doesn't infer memories from ordinary messages", async () => {
    await say(alice, "my birthday is on 3rd March and I live in Delhi");
    expect((await alice.get("/me/memories")).body.memories).toEqual([]);
  });

  it("refuses to store secrets", async () => {
    const call = await say(alice, "remember my password is hunter2");
    expect((await alice.get("/me/memories")).body.memories).toEqual([]);
    expect(call.system).toMatch(/won't store that/);
    const res = await alice.post("/me/memories").send({ text: "card 4111 1111 1111 1111" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("memory_rejected");
  });

  it("supports review, correct and delete from the web", async () => {
    const created = await alice.post("/me/memories").send({ text: "likes mango lassi" });
    expect(created.status).toBe(201);
    const id = created.body.memory.id;
    expect((await alice.patch(`/me/memories/${id}`).send({ text: "loves mango lassi" })).body.memory.text).toBe("loves mango lassi");
    expect((await alice.del(`/me/memories/${id}`)).status).toBe(204);
    expect((await alice.get("/me/memories")).body.memories).toEqual([]);
  });

  it("keeps each user's memories private", async () => {
    const id = (await alice.post("/me/memories").send({ text: "alice secret plan" })).body.memory.id;
    expect((await bob.get("/me/memories")).body.memories).toEqual([]);
    expect((await bob.patch(`/me/memories/${id}`).send({ text: "hacked" })).status).toBe(404);
    expect((await bob.del(`/me/memories/${id}`)).status).toBe(404);
    const call = await say(bob, "what is the plan?");
    expect(call.system).not.toMatch(/alice secret plan/);
  });
});

describe("memory separation", () => {
  it("never puts user facts into the character's backstory section or vice versa", async () => {
    await alice.post("/me/memories").send({ text: "I drink black coffee every morning" });
    const call = await say(alice, "chai or coffee, what do you like?");
    const p = call.system;
    const userSec = p.slice(p.indexOf("## Facts about THE USER"), p.indexOf("\n## ", p.indexOf("## Facts about THE USER") + 1));
    const loreSec = p.slice(p.indexOf("## Your fictional backstory"), p.indexOf("\n## ", p.indexOf("## Your fictional backstory") + 1));
    expect(userSec).toContain("black coffee");
    expect(userSec).not.toContain("adrak");
    expect(loreSec).toContain("adrak");
    expect(loreSec).not.toContain("black coffee");
  });
});

describe("lore reveals", () => {
  it("records a revealed detail once and recalls it later instead of re-offering", async () => {
    await say(alice, "tumhe chai pasand hai ya coffee?");
    const reveals = await prisma.loreReveal.findMany({ where: { userId: alice.userId } });
    expect(reveals.map((r) => r.loreId)).toEqual(["lore-chai"]);
    await say(alice, "achha");
    await say(alice, "hmm");
    const call = await say(alice, "chai pe chalein?");
    expect(call.system).toMatch(/Already shared with them[\s\S]*adrak/);
    expect(call.system).not.toMatch(/New detail you MAY share[\s\S]*adrak/);
  });

  it("does not reveal stage-locked lore at stage 1", async () => {
    const call = await say(alice, "what's your dream for the future?");
    expect(call.system).not.toMatch(/children's book/);
  });

  it("each user has their own reveal history", async () => {
    await say(alice, "chai ya coffee?");
    const call = await say(bob, "chai ya coffee?");
    expect(call.system).toMatch(/New detail you MAY share[\s\S]*adrak/);
  });
});

describe("relationship state", () => {
  it("is created at stage 1 with a first-chat event and shown to the user", async () => {
    await say(alice, "hello there how are you doing");
    const res = await alice.get("/me/relationship");
    expect(res.body.relationship).toMatchObject({ stage: 1, totalStages: 4, paused: false });
    const events = await prisma.relationshipEvent.findMany({ where: { userId: alice.userId } });
    expect(events.map((e) => e.eventType)).toContain("first_chat");
  });

  it("a comfort request pauses progression and is logged with a reason", async () => {
    const call = await say(alice, "can we slow down a bit please");
    expect(call.system).toMatch(/Suggested tone for this reply: gentle/);
    const state = await prisma.relationshipState.findFirstOrThrow({ where: { userId: alice.userId } });
    expect(state.paused).toBe(true);
    const ev = await prisma.relationshipEvent.findFirstOrThrow({ where: { userId: alice.userId, eventType: "comfort_pause" } });
    expect(ev.eventSummary).toMatch(/slow down/);
  });

  it("slow-down, pause/resume and reset controls work and are logged", async () => {
    await prisma.relationshipState.create({ data: { userId: alice.userId, characterId: "00000000-0000-4000-8000-000000000001", stage: 3, trustSignal: 100, intimacySignal: 30 } });
    expect((await alice.post("/me/relationship/slow-down")).body.relationship.stage).toBe(2);
    expect((await alice.post("/me/relationship/pause")).body.relationship.paused).toBe(true);
    expect((await alice.post("/me/relationship/resume")).body.relationship.paused).toBe(false);
    expect((await alice.post("/me/relationship/reset")).body.relationship.stage).toBe(1);
    const types = (await prisma.relationshipEvent.findMany({ where: { userId: alice.userId } })).map((e) => e.eventType);
    expect(types).toEqual(expect.arrayContaining(["stage_down", "paused", "resumed", "reset"]));
  });

  it("puts stage, tone and local time in the prompt", async () => {
    const call = await say(alice, "hello there how are you doing");
    expect(call.system).toMatch(/Relationship stage: 1\. Getting to know each other/);
    expect(call.system).toMatch(/Suggested tone for this reply: \w+/);
    expect(call.system).toMatch(/Their local time: \w+day \d\d:\d\d/);
  });
});

describe("shared-history summaries", () => {
  it(`summarises every ${SUMMARY_EVERY} messages and includes summaries in later prompts`, async () => {
    const id = (await alice.post("/conversations")).body.conversation.id;
    for (let i = 0; i < SUMMARY_EVERY / 2; i++) {
      llm.queue.push(`reply ${i}`);
      // The summary runs in the background right after the reply that crosses the threshold.
      if (i === SUMMARY_EVERY / 2 - 1) llm.queue.push("They talked about exams and chai.");
      await alice.post(`/conversations/${id}/messages`).send({ content: `message number ${i}` });
    }
    // wait for the background summary
    for (let i = 0; i < 50 && !(await prisma.relationshipEvent.count({ where: { eventType: "summary" } })); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const summary = await prisma.relationshipEvent.findFirstOrThrow({ where: { userId: alice.userId, eventType: "summary" } });
    expect(summary.eventSummary).toBe("They talked about exams and chai.");
    const call = await say(alice, "kya yaad hai?");
    expect(call.system).toMatch(/Shared history so far[\s\S]*exams and chai/);
  });
});

describe("preferences", () => {
  it("returns defaults and validates updates", async () => {
    const res = await alice.get("/me/preferences");
    expect(res.body.preferences).toMatchObject({
      timezone: "Asia/Kolkata",
      notifications: { enabled: true, morningTime: "08:30", nightTime: "22:30", checkIns: true, maxPerDay: 3 },
      quietHours: { start: "23:30", end: "07:30" },
    });
    expect((await alice.put("/me/preferences").send({ timezone: "Not/AZone" })).status).toBe(400);
    expect((await alice.put("/me/preferences").send({ notifications: { morningTime: "8am" } })).status).toBe(400);
    const upd = await alice.put("/me/preferences").send({ timezone: "Europe/London", notifications: { nightTime: null }, quietHours: null });
    expect(upd.body.preferences).toMatchObject({ timezone: "Europe/London", notifications: { nightTime: null, morningTime: "08:30" }, quietHours: null });
    expect((await alice.get("/me/preferences")).body.preferences.quietHours).toBeNull();
  });

  it("requires a login", async () => {
    expect((await request(app).get("/me/preferences")).status).toBe(401);
  });
});
