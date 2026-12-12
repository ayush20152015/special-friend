import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { createApp } from "../src/app.js";
import { authService } from "../src/auth/service.js";
import { requireAuth } from "../src/auth/middleware.js";
import { chatService } from "../src/chat/service.js";
import { preferencesService } from "../src/proactive/preferences.js";
import type { Cache } from "../src/cache/cache.js";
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

export function makeApp(llm: LlmProvider, opts: { dailyMessageLimit?: number; rng?: () => number; llmRequestsPerMinute?: number; cache?: Cache } = {}) {
  const chat = chatService({ prisma, llm, historyTurns: 20, retryBackoffMs: 0, dailyMessageLimit: opts.dailyMessageLimit, rng: opts.rng ?? (() => 0.9), cache: opts.cache });
  return createApp({
    checkDb: async () => true,
    cacheStatus: opts.cache?.status,
    api: {
      // Low bcrypt cost keeps tests fast; production uses 12.
      auth: authService(prisma, jwtCfg, { bcryptRounds: 4, onDelete: opts.cache?.forgetUser }),
      chat,
      prefs: preferencesService(prisma, opts.cache),
      requireAuth: requireAuth(prisma, jwtCfg),
      authAttemptsPer15Min: 1000,
      requestsPerMinute: 10_000,
      llmRequestsPerMinute: opts.llmRequestsPerMinute ?? 10_000,
    },
  });
}

export async function resetDb() {
  // Users cascade to conversations, messages, memories, reveals, relationship rows and scheduled messages.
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
    put: (p: string) => request(app).put(p).set("Authorization", `Bearer ${token}`),
    patch: (p: string) => request(app).patch(p).set("Authorization", `Bearer ${token}`),
    del: (p: string) => request(app).delete(p).set("Authorization", `Bearer ${token}`),
  };
}
