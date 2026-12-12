import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { ensureCharacter } from "../src/chat/service.js";
import { LlmError } from "../src/llm/index.js";
import { FakeProvider, makeApp, prisma, resetDb, signUp } from "./helpers.js";

const llm = new FakeProvider();
const app = makeApp(llm);

let alice: Awaited<ReturnType<typeof signUp>>;
beforeEach(async () => {
  await resetDb();
  await ensureCharacter(prisma);
  llm.queue = [];
  llm.calls = [];
  alice = await signUp(app, "alice");
});
afterAll(() => prisma.$disconnect());

async function convo(user = alice) {
  const res = await user.post("/conversations");
  expect(res.status).toBe(200);
  return res.body.conversation.id as string;
}

describe("chat persistence", () => {
  it("requires a login", async () => {
    const res = await request(app).post("/conversations");
    expect(res.status).toBe(401);
  });

  it("returns the same conversation each time", async () => {
    expect(await convo()).toBe(await convo());
  });

  it("saves the user message and the reply, and they survive a new client", async () => {
    const id = await convo();
    llm.queue.push("  Achha ji! Kaise ho?  ");
    const res = await alice.post(`/conversations/${id}/messages`).send({ content: "hi" });
    expect(res.status).toBe(201);
    expect(res.body.reply.content).toBe("Achha ji! Kaise ho?");

    // Read straight from the DB with a fresh client, as after a restart.
    const fresh = new PrismaClient();
    const rows = await fresh.message.findMany({ where: { conversationId: id }, orderBy: { createdAt: "asc" } });
    await fresh.$disconnect();
    expect(rows.map((r) => [r.role, r.content])).toEqual([["user", "hi"], ["assistant", "Achha ji! Kaise ho?"]]);
    expect(rows[1]!.providerModel).toBe("fake-1");

    const list = await alice.get(`/conversations/${id}/messages`);
    expect(list.body.messages).toHaveLength(2);
  });

  it("sends recent history to the provider", async () => {
    const id = await convo();
    await alice.post(`/conversations/${id}/messages`).send({ content: "one" });
    await alice.post(`/conversations/${id}/messages`).send({ content: "two" });
    expect(llm.calls.at(-1)!.messages.map((m) => m.content)).toEqual(["one", "default reply", "two"]);
  });

  it("does not let one user read another's conversation", async () => {
    const id = await convo();
    const bob = await signUp(app, "bob");
    expect((await bob.get(`/conversations/${id}/messages`)).status).toBe(404);
    expect((await bob.post(`/conversations/${id}/messages`).send({ content: "hey" })).status).toBe(404);
  });

  it("validates message content", async () => {
    const id = await convo();
    expect((await alice.post(`/conversations/${id}/messages`).send({ content: "" })).status).toBe(400);
    expect((await alice.post(`/conversations/${id}/messages`).send({ content: "x".repeat(2001) })).status).toBe(400);
  });
});

describe("daily message limit", () => {
  it("blocks a user after the limit without calling the LLM", async () => {
    const limited = makeApp(llm, { dailyMessageLimit: 2 });
    const u = await signUp(limited, "carol");
    const id = (await u.post("/conversations")).body.conversation.id;
    expect((await u.post(`/conversations/${id}/messages`).send({ content: "1" })).status).toBe(201);
    expect((await u.post(`/conversations/${id}/messages`).send({ content: "2" })).status).toBe(201);
    const calls = llm.calls.length;
    const res = await u.post(`/conversations/${id}/messages`).send({ content: "3" });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe("daily_limit_reached");
    expect(llm.calls.length).toBe(calls);
  });
});

describe("provider failures", () => {
  it("keeps the user message on timeout and returns 504", async () => {
    const id = await convo();
    llm.queue.push(new LlmError("timeout", "t", false, "no response in 45000ms"));
    const res = await alice.post(`/conversations/${id}/messages`).send({ content: "hello?" });
    expect(res.status).toBe(504);
    expect(res.body.error.code).toBe("llm_timeout");
    expect(res.body.error.details.reason).toBe("no response in 45000ms");
    expect(llm.calls).toHaveLength(1); // timeouts are not retried
    const rows = await prisma.message.findMany({ where: { conversationId: id } });
    expect(rows.map((r) => r.role)).toEqual(["user"]);
  });

  it("recovers from one rate-limit with the automatic retry", async () => {
    const id = await convo();
    llm.queue.push(new LlmError("rate_limited", "r", true), "phew");
    const res = await alice.post(`/conversations/${id}/messages`).send({ content: "hi" });
    expect(res.status).toBe(201);
    expect(res.body.reply.content).toBe("phew");
  });

  it("returns 502 for an empty reply and lets the client retry", async () => {
    const id = await convo();
    llm.queue.push("   ");
    const res = await alice.post(`/conversations/${id}/messages`).send({ content: "hi" });
    expect(res.status).toBe(502);

    llm.queue.push("Sorry, ab batao!");
    const retry = await alice.post(`/conversations/${id}/retry`);
    expect(retry.status).toBe(201);
    expect(retry.body.reply.content).toBe("Sorry, ab batao!");

    // Nothing to retry once the reply exists.
    expect((await alice.post(`/conversations/${id}/retry`)).status).toBe(409);
  });
});
