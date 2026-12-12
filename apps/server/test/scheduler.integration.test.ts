import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { User } from "@prisma/client";
import { seedCharacter } from "../src/character/seed.js";
import { chatService } from "../src/chat/service.js";
import { LlmError } from "../src/llm/index.js";
import { proactiveScheduler, type ProactiveChannel } from "../src/proactive/scheduler.js";
import { TelegramApiError, isTelegramUnreachable } from "../src/telegram/client.js";
import { FakeProvider, prisma, resetDb } from "./helpers.js";

const llm = new FakeProvider();

class FakeChannel implements ProactiveChannel {
  sent: Array<{ userId: string; text: string }> = [];
  fail: unknown = null;
  async deliver(user: User, text: string) {
    if (this.fail) throw this.fail;
    this.sent.push({ userId: user.id, text });
  }
  isUnreachable = isTelegramUnreachable;
}

/** 08:35 IST on 12 Dec 2026 */
const MORNING = new Date("2026-12-12T03:05:00Z");
let now = MORNING;
let channel: FakeChannel;
let user: User;

function scheduler() {
  const chat = chatService({ prisma, llm, historyTurns: 20, retryBackoffMs: 0, rng: () => 0 });
  return proactiveScheduler({ prisma, chat, llm, channel, clock: () => now });
}

beforeEach(async () => {
  await resetDb();
  await seedCharacter(prisma);
  llm.queue = [];
  llm.calls = [];
  channel = new FakeChannel();
  now = MORNING;
  user = await prisma.user.create({ data: { telegramId: "555", displayName: "Ravi" } });
});
afterAll(() => prisma.$disconnect());

describe("proactive scheduler", () => {
  it("sends a good morning, stores it in history as a proactive message, and marks the job sent", async () => {
    llm.queue.push("Good morning Ravi! ☀️ Chai ho gayi?");
    const r = await scheduler().tick();
    expect(r.sent).toBe(1);
    expect(channel.sent).toEqual([{ userId: user.id, text: "Good morning Ravi! ☀️ Chai ho gayi?" }]);
    const job = await prisma.scheduledMessage.findFirstOrThrow({ where: { userId: user.id } });
    expect(job).toMatchObject({ type: "good_morning", status: "sent", idempotencyKey: `${user.id}:good_morning:2026-12-12` });
    const msg = await prisma.message.findFirstOrThrow({ where: { conversation: { userId: user.id } } });
    expect(msg).toMatchObject({ role: "assistant", source: "proactive" });
    // The prompt tells her it's app-initiated, with no pressure to reply.
    expect(llm.calls[0]!.system).toMatch(/good-morning message/);
    expect(llm.calls[0]!.system).toMatch(/no guilt or pressure/);
  });

  it("is idempotent: repeated or concurrent ticks never double-send", async () => {
    const s = scheduler();
    await s.tick();
    now = new Date(MORNING.getTime() + 60_000);
    await s.tick();
    await Promise.all([scheduler().tick(), scheduler().tick()]);
    expect(channel.sent.length).toBe(1);
    expect(await prisma.scheduledMessage.count()).toBe(1);
  });

  it("sends good night later the same day, then nothing more", async () => {
    await scheduler().tick();
    now = new Date("2026-12-12T17:05:00Z"); // 22:35 IST
    await scheduler().tick();
    expect((await prisma.scheduledMessage.findMany({ orderBy: { scheduledAt: "asc" } })).map((j) => j.type)).toEqual(["good_morning", "good_night"]);
  });

  it("stops after 2 unanswered messages and resumes once the user writes", async () => {
    await scheduler().tick(); // morning
    now = new Date("2026-12-12T17:05:00Z");
    await scheduler().tick(); // night
    now = new Date("2026-12-13T03:05:00Z"); // next morning
    expect((await scheduler().tick()).sent).toBe(0);
    const convo = await prisma.conversation.findFirstOrThrow({ where: { userId: user.id } });
    await prisma.message.create({ data: { conversationId: convo.id, role: "user", content: "gm!", createdAt: new Date("2026-12-13T03:06:00Z") } });
    now = new Date("2026-12-13T03:10:00Z");
    expect((await scheduler().tick()).sent).toBe(1);
  });

  it("respects opt-out and quiet hours", async () => {
    await prisma.user.update({ where: { id: user.id }, data: { notificationPreferences: { enabled: false } } });
    expect((await scheduler().tick()).sent).toBe(0);
    await prisma.user.update({ where: { id: user.id }, data: { notificationPreferences: { morningTime: "06:00" } } });
    now = new Date("2026-12-12T00:35:00Z"); // 06:05 IST, inside default quiet hours
    expect((await scheduler().tick()).sent).toBe(0);
  });

  it("uses the user's own timezone", async () => {
    await prisma.user.update({ where: { id: user.id }, data: { timezone: "America/New_York" } });
    expect((await scheduler().tick()).sent).toBe(0); // 22:05 the previous evening in New York: too early for good night (22:30), too late for morning
  });

  it("falls back to a safe template when the LLM fails, and when context is off", async () => {
    llm.queue.push(new LlmError("timeout", "t", false));
    await scheduler().tick();
    expect(channel.sent[0]!.text).toMatch(/Good morning/i);

    await resetDb();
    await seedCharacter(prisma);
    channel.sent = [];
    user = await prisma.user.create({ data: { telegramId: "556", displayName: "Ravi", notificationPreferences: { useContext: false } } });
    llm.queue.push("Good morning!");
    await scheduler().tick();
    expect(llm.calls.at(-1)!.system).toMatch(/Do not refer to earlier conversations/);
  });

  it("only messages Telegram users (web users have no delivery channel yet)", async () => {
    await prisma.user.create({ data: { email: "web@example.com", passwordHash: "x", displayName: "Web" } });
    const r = await scheduler().tick();
    expect(r.checked).toBe(1);
  });

  it("disables messages if the user blocked the bot, and records the failure", async () => {
    channel.fail = new TelegramApiError("sendMessage", 403, "Forbidden: bot was blocked by the user");
    const r = await scheduler().tick();
    expect(r.failed).toBe(1);
    const job = await prisma.scheduledMessage.findFirstOrThrow();
    expect(job).toMatchObject({ status: "failed", detail: "unreachable" });
    const u = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect((u.notificationPreferences as any).enabled).toBe(false);
  });

  it("a transient failure doesn't retry the same greeting the same day", async () => {
    channel.fail = new Error("network");
    await scheduler().tick();
    channel.fail = null;
    now = new Date(MORNING.getTime() + 5 * 60_000);
    expect((await scheduler().tick()).sent).toBe(0);
  });
});
