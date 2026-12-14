/** Claude session connector: queue, backup, and the MCP endpoint end to end. */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/app.js";
import { authService } from "../src/auth/service.js";
import { requireAuth } from "../src/auth/middleware.js";
import { chatService } from "../src/chat/service.js";
import { connectorQueue } from "../src/connector/queue.js";
import { PrimaryWithBackup } from "../src/llm/index.js";
import { preferencesService } from "../src/proactive/preferences.js";
import { FakeProvider, jwtCfg, prisma, resetDb } from "./helpers.js";

const TOKEN = "c".repeat(40);
const req = { system: "be nice", messages: [{ role: "user" as const, content: "hi" }] };

describe("connector queue", () => {
  it("fails at once when no session is online", async () => {
    const q = connectorQueue();
    await expect(q.provider.generate(req)).rejects.toMatchObject({ kind: "provider_error" });
    expect(q.status()).toMatchObject({ online: false, skippedOffline: 1 });
  });

  it("delivers a job to a polling session and resolves with its reply", async () => {
    const q = connectorQueue();
    const poll = q.next({ waitMs: 2000 }); // the session is waiting
    const reply = q.provider.generate(req);
    const [job] = await poll;
    expect(job).toMatchObject({ system: "be nice", messages: req.messages });
    expect(q.submit(job!.id, "hey!")).toBe(true);
    expect(await reply).toEqual({ text: "hey!", model: "claude-session" });
    expect(q.submit(job!.id, "again")).toBe(false);
    expect(q.status()).toMatchObject({ online: true, pending: 0, answered: 1 });
  });

  it("times out, and leases expire so another poll can take the job", async () => {
    let t = 1_000_000;
    const q = connectorQueue({ replyTimeoutMs: 50, leaseMs: 1000, clock: () => t });
    await q.next();
    const reply = q.provider.generate(req);
    const [job] = await q.next();
    expect(await q.next()).toEqual([]); // leased
    t += 1001;
    expect((await q.next())[0]!.id).toBe(job!.id); // lease expired
    await expect(reply).rejects.toMatchObject({ kind: "timeout" });
    expect(q.submit(job!.id, "late")).toBe(false);
  });

  it("the backup answers whenever the session can't", async () => {
    const backup = new FakeProvider();
    backup.queue.push("from gemini");
    const p = new PrimaryWithBackup(connectorQueue().provider, backup);
    expect(await p.generate(req)).toEqual({ text: "from gemini", model: "fake-1" });
  });
});

describe("MCP endpoint", () => {
  let server: Server;
  let base: string;
  let q: ReturnType<typeof connectorQueue>;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    await resetDb();
    q = connectorQueue({ replyTimeoutMs: 10_000 });
    const backup = new FakeProvider();
    const llm = new PrimaryWithBackup(q.provider, backup);
    const chat = chatService({ prisma, llm, historyTurns: 20, retryBackoffMs: 0, rng: () => 0.9 });
    app = createApp({
      checkDb: async () => true,
      connector: { queue: q, token: TOKEN },
      api: { auth: authService(prisma, jwtCfg, { bcryptRounds: 4 }), chat, prefs: preferencesService(prisma), requireAuth: requireAuth(prisma, jwtCfg), requestsPerMinute: 10_000, llmRequestsPerMinute: 10_000 },
    });
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  const connect = async (url: string, headers: Record<string, string> = {}) => {
    const client = new Client({ name: "test-session", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
    return client;
  };
  const text = (r: any) => r.content[0].text as string;

  it("rejects a missing or wrong token", async () => {
    expect((await request(app).post("/mcp").send({})).status).toBe(401);
    expect((await request(app).post(`/mcp/${"x".repeat(40)}`).send({})).status).toBe(401);
    await expect(connect(`${base}/mcp`, { Authorization: "Bearer nope" })).rejects.toThrow();
  });

  it("lists the tools, with header or URL token", async () => {
    for (const c of [await connect(`${base}/mcp`, { Authorization: `Bearer ${TOKEN}` }), await connect(`${base}/mcp/${TOKEN}`)]) {
      const { tools } = await c.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(["connector_status", "get_reply_jobs", "submit_reply"]);
      expect(c.getInstructions()).toMatch(/submit_reply/);
      await c.close();
    }
  });

  it("round trip: a user's message is answered by the session", async () => {
    const session = await connect(`${base}/mcp/${TOKEN}`);
    // The session is online and waiting.
    const polling = session.callTool({ name: "get_reply_jobs", arguments: { wait_seconds: 10 } });
    await new Promise((r) => setTimeout(r, 100));

    const signup = await request(app).post("/auth/signup").send({ email: "a@example.com", password: "password123", displayName: "Ravi" });
    const auth = { Authorization: `Bearer ${signup.body.token}` };
    const convo = (await request(app).post("/conversations").set(auth)).body.conversation.id;
    const sending = request(app).post(`/conversations/${convo}/messages`).set(auth).send({ content: "aaj ka din kaisa tha?" });
    const sent = sending.then((r) => r); // start the request

    const got = text(await polling);
    expect(got).toMatch(/1 job/);
    const [job] = JSON.parse(got.slice(got.indexOf("\n") + 1));
    expect(job.system_prompt).toMatch(/You are Aanya/);
    expect(job.conversation.at(-1)).toEqual({ role: "user", content: "aaj ka din kaisa tha?" });

    const ack = await session.callTool({ name: "submit_reply", arguments: { job_id: job.job_id, reply: "Accha tha! Tumhara?" } });
    expect(text(ack)).toBe("Sent.");
    const res = await sent;
    expect(res.status).toBe(201);
    expect(res.body.reply.content).toBe("Accha tha! Tumhara?");
    const stored = await prisma.message.findFirstOrThrow({ where: { role: "assistant" } });
    expect(stored.providerModel).toBe("claude-session");

    const status = JSON.parse(text(await session.callTool({ name: "connector_status", arguments: {} })));
    expect(status).toMatchObject({ online: true, answered: 1, pending: 0 });
    await session.close();
  });
});
