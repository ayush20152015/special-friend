/**
 * Memory candidates: validation, consent, idempotency, confirmation/correction, expiry and isolation
 * (brief §8 user_memory_candidates, §9 "never silently promote", §12-C temporary bad day / correction).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { seedCharacter } from "../src/character/seed.js";
import { chatService } from "../src/chat/service.js";
import { candidateRejection, extractCandidates, similarity } from "../src/memory/candidates.js";
import { FakeProvider, makeApp, prisma, resetDb, signUp } from "./helpers.js";

const llm = new FakeProvider();
// Starts at the real time: the HTTP app and database use the real clock, so a fixed date would "expire" one day.
let now = new Date();
const chat = () => chatService({ prisma, llm, historyTurns: 20, retryBackoffMs: 0, rng: () => 0.9, clock: () => now });

beforeEach(async () => {
  await resetDb();
  await seedCharacter(prisma);
  llm.queue = [];
  llm.calls = [];
  now = new Date();
});
afterAll(() => prisma.$disconnect());

const extraction = (items: Array<{ text: string; confidence?: number; category?: string; evidence?: number }>) =>
  JSON.stringify(items.map((i) => ({ category: "fact", confidence: 0.9, evidence: 0, ...i })));

async function userWithMessages(texts: string[], consent = true) {
  const app = makeApp(llm);
  const alice = await signUp(app, "alice");
  await prisma.user.update({ where: { id: alice.userId }, data: { personalizationEnabled: consent } });
  const convo = await prisma.conversation.create({ data: { userId: alice.userId, characterId: "00000000-0000-4000-8000-000000000001" } });
  for (const t of texts) await prisma.message.create({ data: { conversationId: convo.id, role: "user", content: t } });
  return { app, alice, convo };
}

describe("candidate validation", () => {
  it("rejects passing moods, sensitive attributes, secrets and vague text", () => {
    expect(candidateRejection("Feeling sad today")).toBe("temporary_state");
    expect(candidateRejection("Is a sad person")).toBe("temporary_state");
    expect(candidateRejection("Aaj bahut thak gaya")).toBe("temporary_state");
    expect(candidateRejection("Was diagnosed with diabetes")).toBe("sensitive");
    expect(candidateRejection("Votes for a political party")).toBe("sensitive");
    expect(candidateRejection("Their otp is 123456")).toBe("secret");
    expect(candidateRejection("Likes")).toBe("too_vague");
    expect(candidateRejection("Loves mango lassi")).toBeNull();
    expect(candidateRejection("Has an exam on Friday")).toBeNull();
  });

  it("measures word overlap for duplicates and corrections", () => {
    expect(similarity("My exam is on Friday", "my exam is on friday")).toBe(1);
    expect(similarity("My exam is on Friday", "My exam is on Saturday")).toBeGreaterThanOrEqual(0.3);
    expect(similarity("Loves mango lassi", "Has a dog")).toBe(0);
  });
});

describe("extraction", () => {
  it("validates LLM output instead of trusting it", async () => {
    llm.queue.push(
      `Sure! [{"text":"Loves mango lassi","category":"preference","confidence":0.9,"evidence":1},` +
        `{"text":"x","confidence":2,"evidence":0},{"text":"Has a sister named Riya","category":"weird","confidence":0.8,"evidence":9}]`,
    );
    const out = await extractCandidates(llm, {
      messages: [{ id: "m0", content: "hi" }, { id: "m1", content: "mango lassi is the best" }],
      existing: [],
    });
    expect(out).toEqual([
      { text: "Loves mango lassi", category: "preference", confidence: 0.9, evidenceMessageId: "m1" },
      { text: "Has a sister named Riya", category: "fact", confidence: 0.8, evidenceMessageId: null },
    ]);
    llm.queue.push("not json at all");
    expect(await extractCandidates(llm, { messages: [{ id: "m", content: "x" }], existing: [] })).toEqual([]);
  });

  it("is a no-op without personalization consent (the LLM isn't even called)", async () => {
    const { alice } = await userWithMessages(["I love mango lassi"], false);
    const r = await chat().candidates.extractForUser(alice.userId, llm);
    expect(r).toMatchObject({ consent: false, created: 0 });
    expect(llm.calls.length).toBe(0);
  });

  it("queues only valid, new, confident candidates; a temporary bad day never becomes a memory", async () => {
    const { alice } = await userWithMessages(["aaj ka din bahut bura tha, feeling sad", "btw I love mango lassi"]);
    await chat().memories.add(alice.userId, "My exam is on Friday");
    llm.queue.push(
      extraction([
        { text: "Feeling sad today" },
        { text: "Is a sad person" },
        { text: "Loves mango lassi", evidence: 1 },
        { text: "My exam is on Friday" },
        { text: "Might like cricket", confidence: 0.3 },
      ]),
    );
    const r = await chat().candidates.extractForUser(alice.userId, llm);
    expect(r).toMatchObject({ consent: true, created: 1, skipped: { temporary_state: 2, duplicate: 1, low_confidence: 1 } });
    const list = await chat().candidates.list(alice.userId);
    expect(list.map((c) => c.text)).toEqual(["Loves mango lassi"]);
    const row = await prisma.userMemoryCandidate.findFirstOrThrow();
    const evidence = await prisma.message.findUniqueOrThrow({ where: { id: row.evidenceMessageId! } });
    expect(evidence.content).toContain("mango lassi"); // provenance points at the source message
    expect(await prisma.userMemory.count()).toBe(1); // nothing promoted
  });

  it("is idempotent: running twice doesn't duplicate candidates", async () => {
    const { alice } = await userWithMessages(["I love mango lassi"]);
    llm.queue.push(extraction([{ text: "Loves mango lassi" }]), extraction([{ text: "Loves mango lassi" }]));
    await chat().candidates.extractForUser(alice.userId, llm);
    const r2 = await chat().candidates.extractForUser(alice.userId, llm);
    expect(r2).toMatchObject({ created: 0, skipped: { already_suggested: 1 } });
    expect(await prisma.userMemoryCandidate.count()).toBe(1);
  });
});

describe("review", () => {
  it("unconfirmed candidates never reach the prompt; confirmed ones do, with provenance", async () => {
    const { app, alice, convo } = await userWithMessages(["I love mango lassi"]);
    llm.queue.push(extraction([{ text: "Loves mango lassi" }]));
    await chat().candidates.extractForUser(alice.userId, llm);

    llm.queue.push("ok");
    await alice.post(`/conversations/${convo.id}/messages`).send({ content: "mango lassi peene chalein?" });
    expect(llm.calls.at(-1)!.system).not.toContain("Loves mango lassi");

    const [c] = (await alice.get("/me/memory-candidates")).body.candidates;
    const res = await alice.post(`/me/memory-candidates/${c.id}/confirm`);
    expect(res.body.memory).toMatchObject({ text: "Loves mango lassi", source: "suggestion" });
    expect((await alice.get("/me/memory-candidates")).body.candidates).toEqual([]);

    llm.queue.push("ok");
    await alice.post(`/conversations/${convo.id}/messages`).send({ content: "mango lassi peene chalein?" });
    expect(llm.calls.at(-1)!.system).toMatch(/"Loves mango lassi" \(you confirmed it on/);
    void app;
  });

  it("a discarded suggestion isn't suggested again", async () => {
    const { alice } = await userWithMessages(["I love mango lassi"]);
    llm.queue.push(extraction([{ text: "Loves mango lassi" }]), extraction([{ text: "loves  MANGO lassi" }]));
    await chat().candidates.extractForUser(alice.userId, llm);
    const [c] = await chat().candidates.list(alice.userId);
    expect((await alice.post(`/me/memory-candidates/${c!.id}/reject`)).status).toBe(204);
    const r = await chat().candidates.extractForUser(alice.userId, llm);
    expect(r.created).toBe(0);
    expect(await chat().candidates.list(alice.userId)).toEqual([]);
  });

  it("confirming a conflicting suggestion corrects the old memory with an audit trail", async () => {
    const { alice } = await userWithMessages(["exam shift ho gaya, ab Saturday ko hai"]);
    const old = await chat().memories.add(alice.userId, "My exam is on Friday");
    llm.queue.push(extraction([{ text: "My exam is on Saturday", category: "plan" }]));
    await chat().candidates.extractForUser(alice.userId, llm);
    const [c] = (await alice.get("/me/memory-candidates")).body.candidates;
    expect(c.replacesMemoryText).toBe("My exam is on Friday");
    await alice.post(`/me/memory-candidates/${c.id}/confirm`);
    const mems = (await alice.get("/me/memories")).body.memories;
    expect(mems).toEqual([expect.objectContaining({ id: old.id, text: "My exam is on Saturday", version: 2 })]);
    const rev = (await alice.get(`/me/memories/${old.id}/revisions`)).body.revisions;
    expect(rev[0]).toMatchObject({ previousText: "My exam is on Friday", reason: "suggestion_confirmed" });
  });

  it("a decided suggestion can't be decided again", async () => {
    const { alice } = await userWithMessages(["I love mango lassi"]);
    llm.queue.push(extraction([{ text: "Loves mango lassi" }]));
    await chat().candidates.extractForUser(alice.userId, llm);
    const [c] = await chat().candidates.list(alice.userId);
    await alice.post(`/me/memory-candidates/${c!.id}/confirm`);
    expect((await alice.post(`/me/memory-candidates/${c!.id}/reject`)).status).toBe(409);
  });

  it("suggestions expire after 14 days", async () => {
    const { alice } = await userWithMessages(["I love mango lassi"]);
    llm.queue.push(extraction([{ text: "Loves mango lassi" }]));
    await chat().candidates.extractForUser(alice.userId, llm);
    now = new Date(now.getTime() + 15 * 86_400_000);
    expect(await chat().candidates.list(alice.userId)).toEqual([]);
    expect((await prisma.userMemoryCandidate.findFirstOrThrow()).status).toBe("expired");
  });

  it("another user can't see or decide my suggestions", async () => {
    const { app, alice } = await userWithMessages(["I love mango lassi"]);
    llm.queue.push(extraction([{ text: "Loves mango lassi" }]));
    await chat().candidates.extractForUser(alice.userId, llm);
    const [c] = await chat().candidates.list(alice.userId);
    const bob = await signUp(app, "bob");
    expect((await bob.get("/me/memory-candidates")).body.candidates).toEqual([]);
    expect((await bob.post(`/me/memory-candidates/${c!.id}/confirm`)).status).toBe(404);
  });

  it("personalization is on by default, with a one-time notice, and can be turned off", async () => {
    const app = makeApp(llm);
    const u = await signUp(app, "carol");
    expect((await u.get("/me/preferences")).body.preferences).toMatchObject({ personalization: true, personalizationNoticePending: true });
    const acked = await u.post("/me/preferences/personalization-notice/ack");
    expect(acked.body.preferences).toMatchObject({ personalization: true, personalizationNoticePending: false });
    expect((await u.put("/me/preferences").send({ personalization: false })).body.preferences).toMatchObject({ personalization: false, personalizationNoticePending: false });
  });

  it("choosing either way also counts as having seen the notice", async () => {
    const u = await signUp(makeApp(llm), "dave");
    expect((await u.put("/me/preferences").send({ personalization: true })).body.preferences.personalizationNoticePending).toBe(false);
  });

  it("deleting the account deletes candidates and revisions", async () => {
    const { alice } = await userWithMessages(["I love mango lassi"]);
    const m = await chat().memories.add(alice.userId, "My exam is on Friday");
    await chat().memories.update(alice.userId, m.id, "My exam is on Saturday");
    llm.queue.push(extraction([{ text: "Loves mango lassi" }]));
    await chat().candidates.extractForUser(alice.userId, llm);
    await alice.del("/auth/me");
    expect(await prisma.userMemoryCandidate.count()).toBe(0);
    expect(await prisma.userMemoryRevision.count()).toBe(0);
  });
});
