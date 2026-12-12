import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { createApp } from "../src/app.js";
import { authService } from "../src/auth/service.js";
import { requireAuth } from "../src/auth/middleware.js";
import { chatService } from "../src/chat/service.js";
import { LlmError, type LlmProvider, type LlmRequest } from "../src/llm/index.js";

export const prisma = new PrismaClient();
export const jwtCfg = { secret: "test-secret-".padEnd(40, "x"), expiresIn: "1h" };

/** Scriptable fake provider: queue results or errors. */
export class FakeProvider implements LlmProvider {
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

export function makeApp(llm: LlmProvider, opts: { dailyMessageLimit?: number } = {}) {
  return createApp({
    checkDb: async () => true,
    api: {
      // Low bcrypt cost keeps tests fast; production uses 12.
      auth: authService(prisma, jwtCfg, { bcryptRounds: 4 }),
      chat: chatService({ prisma, llm, historyTurns: 20, retryBackoffMs: 0, dailyMessageLimit: opts.dailyMessageLimit }),
      requireAuth: requireAuth(prisma, jwtCfg),
      authAttemptsPer15Min: 1000,
    },
  });
}

export async function resetDb() {
  await prisma.message.deleteMany();
  await prisma.conversation.deleteMany();
  await prisma.user.deleteMany();
}

/** Signs up and returns helpers that send the user's bearer token. */
export async function signUp(app: ReturnType<typeof makeApp>, name = "alice") {
  const res = await request(app).post("/auth/signup").send({ email: `${name}@example.com`, password: "password123", displayName: name });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  const token = res.body.token as string;
  return {
    token,
    userId: res.body.user.id as string,
    post: (p: string) => request(app).post(p).set("Authorization", `Bearer ${token}`),
    get: (p: string) => request(app).get(p).set("Authorization", `Bearer ${token}`),
  };
}
