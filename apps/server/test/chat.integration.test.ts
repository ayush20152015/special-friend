import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { createApp } from "../src/app.js";
import { devAuth } from "../src/lib/auth.js";
import { chatService, ensureCharacter } from "../src/chat/service.js";
import { LlmError, type LlmProvider, type LlmRequest } from "../src/llm/index.js";

const prisma = new PrismaClient();

/** Scriptable fake provider: queue results or errors. */
class FakeProvider implements LlmProvider {
  name = "fake";
  queue: Array<string | LlmError> = [];
  calls: LlmRequest[] = [];
  async generate(req: LlmRequest) {
    this.calls.push(req);
    const next = this.queue.shift() ?? "default reply";
    if (next instanceof LlmError) throw next;
    return { text: next, model: "fake-1" };
  }
}

const llm = new FakeProvider();
const app = createApp({
  checkDb: async () => true,
  chat: { service: chatService({ prisma, llm, historyTurns: 20, retryBackoffMs: 0 }), auth: devAuth(prisma, { enabled: true }) },
});
const as = (user: string) => ({
  post: (p: string) => request(app).post(p).set("x-dev-user", user),
  get: (p: string) => request(app).get(p).set("x-dev-user", user),
});

beforeAll(async () => {
  await ensureCharacter(prisma);
});
beforeEach(async () => {
  await prisma.message.deleteMany();
  await prisma.conversation.deleteMany();
  await prisma.user.deleteMany();
  llm.queue = [];
  llm.calls = [];
});
afterAll(() => prisma.$disconnect());

async function convo(user = "alice") {
  const res = await as(user).post("/conversations");
  expect(res.status).toBe(200);
  return res.body.conversation.id as string;
}

describe("chat persistence", () => {
  it("requires the dev auth header", async () => {
    const res = await request(app).post("/conversations");
    expect(res.status).toBe(401);
  });

  it("returns the same conversation each time", async () => {
    expect(await convo()).toBe(await convo());
  });

  it("saves the user message and the reply, and they survive a new client", async () => {
    const id = await convo();
    llm.queue.push("  Achha ji! Kaise ho?  ");
    const res = await as("alice").post(`/conversations/${id}/messages`).send({ content: "hi" });
    expect(res.status).toBe(201);
    expect(res.body.reply.content).toBe("Achha ji! Kaise ho?");

    // Read straight from the DB with a fresh client, as after a restart.
    const fresh = new PrismaClient();
    const rows = await fresh.message.findMany({ where: { conversationId: id }, orderBy: { createdAt: "asc" } });
    await fresh.$disconnect();
    expect(rows.map((r) => [r.role, r.content])).toEqual([["user", "hi"], ["assistant", "Achha ji! Kaise ho?"]]);
    expect(rows[1]!.providerModel).toBe("fake-1");

    const list = await as("alice").get(`/conversations/${id}/messages`);
    expect(list.body.messages).toHaveLength(2);
  });

  it("sends recent history to the provider", async () => {
    const id = await convo();
    await as("alice").post(`/conversations/${id}/messages`).send({ content: "one" });
    await as("alice").post(`/conversations/${id}/messages`).send({ content: "two" });
    expect(llm.calls.at(-1)!.messages.map((m) => m.content)).toEqual(["one", "default reply", "two"]);
  });

  it("does not let one user read another's conversation", async () => {
    const id = await convo("alice");
    expect((await as("bob").get(`/conversations/${id}/messages`)).status).toBe(404);
    expect((await as("bob").post(`/conversations/${id}/messages`).send({ content: "hey" })).status).toBe(404);
  });

  it("validates message content", async () => {
    const id = await convo();
    expect((await as("alice").post(`/conversations/${id}/messages`).send({ content: "" })).status).toBe(400);
    expect((await as("alice").post(`/conversations/${id}/messages`).send({ content: "x".repeat(2001) })).status).toBe(400);
  });
});

describe("app access key", () => {
  const keyed = createApp({
    checkDb: async () => true,
    chat: {
      service: chatService({ prisma, llm, historyTurns: 20, retryBackoffMs: 0 }),
      auth: devAuth(prisma, { enabled: true, accessKey: "k".repeat(32) }),
    },
  });

  it("rejects requests without the right key", async () => {
    expect((await request(keyed).post("/conversations").set("x-dev-user", "alice")).status).toBe(401);
    expect((await request(keyed).post("/conversations").set("x-dev-user", "alice").set("x-app-key", "wrong")).status).toBe(401);
  });

  it("accepts the right key", async () => {
    const res = await request(keyed).post("/conversations").set("x-dev-user", "alice").set("x-app-key", "k".repeat(32));
    expect(res.status).toBe(200);
  });

  it("leaves /health open for the platform's health check", async () => {
    expect((await request(keyed).get("/health")).status).toBe(200);
  });
});

describe("provider failures", () => {
  it("keeps the user message on timeout and returns 504", async () => {
    const id = await convo();
    llm.queue.push(new LlmError("timeout", "t", true), new LlmError("timeout", "t", true));
    const res = await as("alice").post(`/conversations/${id}/messages`).send({ content: "hello?" });
    expect(res.status).toBe(504);
    expect(res.body.error.code).toBe("llm_timeout");
    const rows = await prisma.message.findMany({ where: { conversationId: id } });
    expect(rows.map((r) => r.role)).toEqual(["user"]);
  });

  it("recovers from one rate-limit with the automatic retry", async () => {
    const id = await convo();
    llm.queue.push(new LlmError("rate_limited", "r", true), "phew");
    const res = await as("alice").post(`/conversations/${id}/messages`).send({ content: "hi" });
    expect(res.status).toBe(201);
    expect(res.body.reply.content).toBe("phew");
  });

  it("returns 502 for an empty reply and lets the client retry", async () => {
    const id = await convo();
    llm.queue.push("   ");
    const res = await as("alice").post(`/conversations/${id}/messages`).send({ content: "hi" });
    expect(res.status).toBe(502);

    llm.queue.push("Sorry, ab batao!");
    const retry = await as("alice").post(`/conversations/${id}/retry`);
    expect(retry.status).toBe(201);
    expect(retry.body.reply.content).toBe("Sorry, ab batao!");

    // Nothing to retry once the reply exists.
    expect((await as("alice").post(`/conversations/${id}/retry`)).status).toBe(409);
  });
});
