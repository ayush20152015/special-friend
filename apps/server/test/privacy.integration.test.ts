/** Phase 6 privacy: export, deletion audit across every user table, retention, metrics. */
import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { chatService } from "../src/chat/service.js";
import { metrics } from "../src/lib/metrics.js";
import { personalizationJob } from "../src/personalization/job.js";
import { FakeProvider, makeApp, prisma, resetDb, signUp } from "./helpers.js";

const llm = new FakeProvider();
beforeEach(async () => {
  await resetDb();
  await prisma.personalizationRun.deleteMany();
  llm.queue = [];
  metrics.reset();
});

/** A user with something in every table. */
async function busyUser(app: ReturnType<typeof makeApp>, name: string) {
  const u = await signUp(app, name);
  const convo = (await u.post("/conversations")).body.conversation.id;
  llm.queue.push("hello!");
  await u.post(`/conversations/${convo}/messages`).send({ content: "I got the job! mango lassi party" });
  const mem = (await u.post("/me/memories").send({ text: "Loves mango lassi" })).body.memory;
  await u.patch(`/me/memories/${mem.id}`).send({ text: "Loves mango lassi a lot" });
  await u.put("/me/behaviour-profile").send({ language: "hinglish" });
  await u.post("/me/feedback").send({ kind: "thumbs_up" });
  await u.put("/me/preferences").send({ personalization: true });
  await u.post("/me/relationship/pause");
  return u;
}

describe("data export", () => {
  it("includes everything about the user, no password hash, no other users", async () => {
    const app = makeApp(llm);
    const alice = await busyUser(app, "alice");
    await busyUser(app, "bob");
    const res = await alice.get("/me/export");
    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename="special-friend-export-/);
    const a = res.body.account;
    expect(res.body.format).toBe("special-friend-export-v1");
    expect(a.email).toBe("alice@example.com");
    expect(a.passwordHash).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toMatch(/\$2[aby]\$/); // no bcrypt hash anywhere
    expect(a.conversations[0].messages.map((m: any) => m.content)).toEqual(["I got the job! mango lassi party", "hello!"]);
    expect(a.memories[0].memoryText ?? a.memories[0].text).toMatch(/a lot/);
    expect(a.memoryRevisions.length).toBeGreaterThan(0);
    expect(a.behaviorProfile.preferences.language).toBe("hinglish");
    expect(a.profileChanges.length).toBe(1);
    expect(a.feedbackEvents.length).toBe(1);
    expect(JSON.stringify(res.body)).not.toMatch(/bob@example.com/);
  });

  it("needs a login", async () => {
    expect((await request(makeApp(llm)).get("/me/export")).status).toBe(401);
  });
});

describe("deletion audit", () => {
  it("deleting an account leaves no row in any table with a user_id column", async () => {
    const app = makeApp(llm);
    const alice = await busyUser(app, "alice");
    await busyUser(app, "bob");
    expect((await alice.del("/auth/me")).status).toBe(204);

    // Every table that has a user_id column, found from the schema itself: new tables are covered automatically.
    const tables = await prisma.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'user_id'`;
    expect(tables.length).toBeGreaterThanOrEqual(10);
    for (const { table_name } of tables) {
      const [{ n }] = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "${table_name}" WHERE user_id = $1`, alice.userId);
      expect(Number(n), table_name).toBe(0);
    }
    // Messages hang off conversations.
    expect(await prisma.message.count({ where: { conversation: { userId: alice.userId } } })).toBe(0);
    // Bob is untouched.
    expect(await prisma.userMemory.count()).toBe(1);
  });
});

describe("retention", () => {
  it("the nightly job prunes old feedback and behaviour labels only", async () => {
    const app = makeApp(llm);
    const alice = await busyUser(app, "alice");
    const old = new Date("2026-01-01T00:00:00Z");
    await prisma.userFeedbackEvent.updateMany({ data: { createdAt: old } });
    await prisma.userFeedbackEvent.create({ data: { userId: alice.userId, kind: "thumbs_down" } });
    await prisma.message.updateMany({ where: { role: "assistant" }, data: { createdAt: old } });

    const chat = chatService({ prisma, llm, historyTurns: 20 });
    llm.queue.push("[]");
    const out = await personalizationJob({ prisma, llm, candidates: chat.candidates, retentionDays: 30, backoffMs: 0 }).run();
    expect(out).toMatchObject({ status: "succeeded", counts: { feedbackPruned: 1, behaviourLabelsPruned: 1 } });
    expect(await prisma.userFeedbackEvent.count()).toBe(1);
    expect(await prisma.message.count({ where: { role: "assistant" } })).toBe(1); // the message itself stays
  });
});

describe("monitoring", () => {
  it("counts LLM calls, policy rules and fallbacks, without ids or content", async () => {
    const app = makeApp(llm);
    const u = await signUp(app, "alice");
    const convo = (await u.post("/conversations")).body.conversation.id;
    llm.queue.push("ok");
    await u.post(`/conversations/${convo}/messages`).send({ content: "mujhe kuch din akela chhod do please" });
    const snap = metrics.snapshot();
    expect(snap.counters).toMatchObject({ "llm.request": 1, "behaviour.predicted": 1, "policy.requested_space": 1 });
    expect(snap.timings["llm.latency"]!.count).toBe(1);
    expect(snap.rates.llmErrorRate).toBe(0);
    expect(JSON.stringify(snap)).not.toMatch(/akela|alice|[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it("metrics are behind the internal bearer secret; health shows components", async () => {
    const secret = "m".repeat(40);
    const chat = chatService({ prisma, llm, historyTurns: 20 });
    const app = createApp({
      checkDb: async () => true,
      personalization: { job: personalizationJob({ prisma, llm, candidates: chat.candidates }), secret },
      components: async () => ({ embeddings: "off", behaviour: "rules", nightly: null }),
    });
    expect((await request(app).get("/internal/metrics")).status).toBe(401);
    expect((await request(app).get("/internal/metrics").set("Authorization", `Bearer ${secret}`)).body.counters).toBeDefined();
    expect((await request(app).get("/health")).body.components).toEqual({ embeddings: "off", behaviour: "rules", nightly: null });
  });
});

describe("CORS", () => {
  it("only the configured website origin gets CORS headers; no-Origin clients still work", async () => {
    const app = createApp({ checkDb: async () => true, corsOrigins: ["https://special-friend-web.onrender.com"] });
    const ok = await request(app).get("/health").set("Origin", "https://special-friend-web.onrender.com");
    expect(ok.headers["access-control-allow-origin"]).toBe("https://special-friend-web.onrender.com");
    const evil = await request(app).get("/health").set("Origin", "https://evil.example");
    expect(evil.headers["access-control-allow-origin"]).toBeUndefined();
    expect((await request(app).get("/health")).status).toBe(200);
  });
});
