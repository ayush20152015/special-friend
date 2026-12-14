import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { chatService } from "../src/chat/service.js";
import { seedCharacter } from "../src/character/seed.js";
import { LlmError } from "../src/llm/index.js";
import { telegramBot, type TelegramUpdate } from "../src/telegram/bot.js";
import { preferencesService } from "../src/proactive/preferences.js";
import type { TelegramApi } from "../src/telegram/client.js";
import { TELEGRAM_WEBHOOK_PATH } from "../src/routes/telegram.js";
import { FakeProvider, prisma, resetDb } from "./helpers.js";

class FakeTelegram implements TelegramApi {
  sent: Array<{ chatId: number; text: string }> = [];
  typing = 0;
  async sendMessage(chatId: number, text: string) {
    this.sent.push({ chatId, text });
  }
  async sendTyping() {
    this.typing++;
  }
  async setWebhook() {}
  async setMyCommands() {}
  async getWebhookInfo() {
    return { url: "", pending_update_count: 0 };
  }
}

const llm = new FakeProvider();
let tg: FakeTelegram;
let bot: ReturnType<typeof telegramBot>;
let nextId = 1;

function make(dailyMessageLimit = 100) {
  tg = new FakeTelegram();
  const chat = chatService({ prisma, llm, historyTurns: 20, retryBackoffMs: 0, dailyMessageLimit, rng: () => 0.9 });
  bot = telegramBot({ prisma, chat, prefs: preferencesService(prisma), api: tg });
}

const msg = (text: string | undefined, from = 111, chatType = "private"): TelegramUpdate => ({
  update_id: nextId++,
  message: { message_id: nextId, chat: { id: from, type: chatType }, from: { id: from, first_name: "Ravi" }, text },
});

beforeEach(async () => {
  await resetDb();
  await seedCharacter(prisma);
  llm.queue = [];
  llm.calls = [];
  make();
});
afterAll(() => prisma.$disconnect());

describe("telegram bot", () => {
  it("/start creates a user and greets them by name", async () => {
    await bot.handleUpdate(msg("/start"));
    const user = await prisma.user.findUnique({ where: { telegramId: "111" } });
    expect(user?.displayName).toBe("Ravi");
    expect(tg.sent.at(-1)!.text).toMatch(/Hii Ravi! Main Aanya hoon/);
  });

  it("replies to text through the shared chat service and stores history", async () => {
    llm.queue.push("Achha ji! Kaise ho?");
    await bot.handleUpdate(msg("Sorry, aaj busy tha"));
    // Her reply, then (first chat only) the one-time personalization notice.
    expect(tg.sent.at(-2)).toEqual({ chatId: 111, text: "Achha ji! Kaise ho?" });
    expect(tg.sent.at(-1)!.text).toMatch(/personalization off/);
    expect(tg.typing).toBeGreaterThan(0);
    const rows = await prisma.message.findMany({ orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => [r.role, r.content])).toEqual([["user", "Sorry, aaj busy tha"], ["assistant", "Achha ji! Kaise ho?"]]);
  });

  it("keeps separate history per Telegram user", async () => {
    await bot.handleUpdate(msg("hi from A", 1));
    await bot.handleUpdate(msg("hi from B", 2));
    expect(llm.calls.at(-1)!.messages.map((m) => m.content)).toEqual(["hi from B"]);
  });

  it("settings commands update preferences and validate input", async () => {
    await bot.handleUpdate(msg("/morning 7:45"));
    expect(tg.sent.at(-1)!.text).toMatch(/Good-morning at 07:45 \(Asia\/Kolkata\)/);
    await bot.handleUpdate(msg("/night off"));
    await bot.handleUpdate(msg("/quiet 23:00-06:30"));
    await bot.handleUpdate(msg("/timezone Mars/Olympus"));
    expect(tg.sent.at(-1)!.text).toMatch(/Unknown timezone/);
    await bot.handleUpdate(msg("/timezone Europe/London"));
    await bot.handleUpdate(msg("/checkins off"));
    await bot.handleUpdate(msg("/morning 25:00"));
    expect(tg.sent.at(-1)!.text).toMatch(/24-hour time/);
    await bot.handleUpdate(msg("/settings"));
    const s = tg.sent.at(-1)!.text;
    expect(s).toMatch(/Good morning: 07:45/);
    expect(s).toMatch(/Good night: off/);
    expect(s).toMatch(/Quiet hours: 23:00–06:30/);
    expect(s).toMatch(/Timezone: Europe\/London/);
    expect(s).toMatch(/Check-ins: off/);
  });

  it("/pause and /resume toggle app-initiated messages", async () => {
    await bot.handleUpdate(msg("/pause"));
    await bot.handleUpdate(msg("/settings"));
    expect(tg.sent.at(-1)!.text).toMatch(/paused/);
    await bot.handleUpdate(msg("/resume"));
    await bot.handleUpdate(msg("/settings"));
    expect(tg.sent.at(-1)!.text).toMatch(/Messages she starts: on/);
  });

  it("/remember, /memories and /forget manage user memories; secrets are refused", async () => {
    await bot.handleUpdate(msg("/remember my exam is on Friday"));
    await bot.handleUpdate(msg("/remember I love mango lassi"));
    await bot.handleUpdate(msg("/remember my otp is 123456"));
    expect(tg.sent.at(-1)!.text).toMatch(/don't store/);
    await bot.handleUpdate(msg("/memories"));
    expect(tg.sent.at(-1)!.text).toMatch(/1\. my exam is on Friday\n2\. I love mango lassi/);
    await bot.handleUpdate(msg("/forget 1"));
    await bot.handleUpdate(msg("/memories"));
    expect(tg.sent.at(-1)!.text).not.toMatch(/exam/);
    await bot.handleUpdate(msg("/forget all"));
    expect(await prisma.userMemory.count()).toBe(0);
  });

  it("relationship commands explain, slow down, pause and reset", async () => {
    await bot.handleUpdate(msg("/relationship"));
    expect(tg.sent.at(-1)!.text).toMatch(/Stage 1 of 4: Getting to know each other/);
    await bot.handleUpdate(msg("/pause_progress"));
    expect(tg.sent.at(-1)!.text).toMatch(/paused/);
    await bot.handleUpdate(msg("/reset_relationship"));
    expect(tg.sent.at(-1)!.text).toMatch(/Fresh start/);
  });

  it("/personalization, /suggestions, /keep and /discard manage suggested memories", async () => {
    await bot.handleUpdate(msg("/settings"));
    expect(tg.sent.at(-1)!.text).toMatch(/Memory suggestions from chats: on/); // on by default
    await bot.handleUpdate(msg("/personalization off"));
    await bot.handleUpdate(msg("/settings"));
    expect(tg.sent.at(-1)!.text).toMatch(/Memory suggestions from chats: off/);
    await bot.handleUpdate(msg("/personalization on"));
    await bot.handleUpdate(msg("/suggestions"));
    expect(tg.sent.at(-1)!.text).toMatch(/No suggestions right now/);
    const user = await prisma.user.findUniqueOrThrow({ where: { telegramId: "111" } });
    for (const [i, t] of ["Loves mango lassi", "Has a dog named Bruno"].entries()) {
      await prisma.userMemoryCandidate.create({
        data: { userId: user.id, candidateText: t, normalizedText: t.toLowerCase(), category: "fact", confidence: 0.9, source: "test", createdAt: new Date(Date.now() - 60_000 + i * 1000), expiresAt: new Date(Date.now() + 86_400_000) },
      });
    }
    await bot.handleUpdate(msg("/suggestions"));
    expect(tg.sent.at(-1)!.text).toMatch(/1\. Loves mango lassi\n2\. Has a dog named Bruno/);
    await bot.handleUpdate(msg("/keep 1"));
    expect(tg.sent.at(-1)!.text).toMatch(/Saved/);
    await bot.handleUpdate(msg("/discard 1"));
    expect(tg.sent.at(-1)!.text).toMatch(/won't suggest/);
    await bot.handleUpdate(msg("/memories"));
    expect(tg.sent.at(-1)!.text).toMatch(/Loves mango lassi/);
    expect(tg.sent.at(-1)!.text).not.toMatch(/Bruno/);
  });

  it("never goes silent: an unexpected error still gets a reply", async () => {
    const chat = chatService({ prisma, llm, historyTurns: 20, retryBackoffMs: 0, rng: () => 0.9 });
    const broken = { ...chat, getOrCreateConversation: async () => { throw new Error("connection reset"); } };
    bot = telegramBot({ prisma, chat: broken as typeof chat, prefs: preferencesService(prisma), api: tg });
    await bot.handleUpdate(msg("hello?"));
    expect(tg.sent.at(-1)!.text).toMatch(/kuch gadbad ho gayi/);
  });

  it("never goes silent: a failing command still gets a reply", async () => {
    const prefs = preferencesService(prisma);
    const chat = chatService({ prisma, llm, historyTurns: 20, retryBackoffMs: 0, rng: () => 0.9 });
    bot = telegramBot({ prisma, chat, prefs: { ...prefs, get: async () => { throw new Error("timeout"); } }, api: tg });
    await bot.handleUpdate(msg("/settings"));
    expect(tg.sent.at(-1)!.text).toMatch(/kuch gadbad ho gayi/);
  });

  it("a failed apology doesn't crash the handler", async () => {
    const chat = chatService({ prisma, llm, historyTurns: 20, retryBackoffMs: 0, rng: () => 0.9 });
    const failing = Object.assign(new FakeTelegram(), { sendMessage: async () => { throw new Error("telegram down"); } });
    bot = telegramBot({ prisma, chat: { ...chat, getOrCreateConversation: async () => { throw new Error("x"); } } as typeof chat, prefs: preferencesService(prisma), api: failing });
    await expect(bot.handleUpdate(msg("hi"))).resolves.toBeUndefined();
  });

  it("/style shows and changes the reply style", async () => {
    await bot.handleUpdate(msg("/style"));
    expect(tg.sent.at(-1)!.text).toMatch(/Language: auto/);
    await bot.handleUpdate(msg("/style language hinglish"));
    expect(tg.sent.at(-1)!.text).toMatch(/Language: hinglish/);
    await bot.handleUpdate(msg("/style shorter"));
    expect(tg.sent.at(-1)!.text).toMatch(/Length: short/);
    await bot.handleUpdate(msg("/style romance off"));
    const p = await prisma.userBehaviorProfile.findFirstOrThrow();
    expect(p.version).toBe(3);
    expect(p.preferences).toMatchObject({ language: "hinglish", responseLength: "short", romance: "off" });
    await bot.handleUpdate(msg("/style banana"));
    expect(tg.sent.at(-1)!.text).toMatch(/Try: \/style/);
  });

  it("tells a user once, after her reply, that personalization is on", async () => {
    await bot.handleUpdate(msg("hi"));
    const texts = tg.sent.map((m) => m.text);
    expect(texts.filter((t) => t.includes("/personalization off"))).toHaveLength(1);
    expect(texts.indexOf(texts.find((t) => t.includes("/personalization off"))!)).toBe(texts.length - 1); // after the reply
    await bot.handleUpdate(msg("aur batao"));
    expect(tg.sent.filter((m) => m.text.includes("/personalization off"))).toHaveLength(1);
    const u = await prisma.user.findFirstOrThrow();
    expect(u.personalizationEnabled).toBe(true);
    expect(u.personalizationNoticeAt).not.toBeNull();
  });

  it("unknown commands get a hint", async () => {
    await bot.handleUpdate(msg("/dance"));
    expect(tg.sent.at(-1)!.text).toMatch(/\/help/);
  });

  it("ignores a duplicate update (Telegram retry)", async () => {
    const u = msg("hello");
    await bot.handleUpdate(u);
    await bot.handleUpdate(u);
    expect(llm.calls).toHaveLength(1);
  });

  it("handles non-text, group chats and over-long messages without calling the LLM", async () => {
    await bot.handleUpdate(msg(undefined));
    expect(tg.sent.at(-1)!.text).toMatch(/sirf text/);
    await bot.handleUpdate(msg("hi", 111, "group"));
    expect(tg.sent.at(-1)!.text).toMatch(/private messages/);
    await bot.handleUpdate(msg("x".repeat(2001)));
    expect(tg.sent.at(-1)!.text).toMatch(/lamba/);
    expect(llm.calls).toHaveLength(0);
  });

  it("sends a friendly message when the LLM fails", async () => {
    llm.queue.push(new LlmError("timeout", "t", false));
    await bot.handleUpdate(msg("hello"));
    expect(tg.sent.at(-1)!.text).toMatch(/reply nahi kar paa rahi/);
  });

  it("enforces the daily limit", async () => {
    make(1);
    await bot.handleUpdate(msg("one"));
    await bot.handleUpdate(msg("two"));
    expect(tg.sent.at(-1)!.text).toMatch(/daily message limit/);
    expect(llm.calls).toHaveLength(1);
  });

  it("/delete removes the user and all their messages", async () => {
    await bot.handleUpdate(msg("hello"));
    await bot.handleUpdate(msg("/delete"));
    expect(await prisma.user.count({ where: { telegramId: "111" } })).toBe(0);
    expect(await prisma.message.count()).toBe(0);
    expect(tg.sent.at(-1)!.text).toMatch(/delete ho gayi/);
  });
});

describe("telegram webhook route", () => {
  const secret = "webhook-secret-123456";
  const handled: TelegramUpdate[] = [];
  const app = createApp({
    checkDb: async () => true,
    telegram: { bot: { stats: () => ({ lastUpdateAt: null, lastOutcome: null, lastFailure: null, updatesHandled: 0 }), handleUpdate: async (u) => void handled.push(u) }, secret },
  });

  it("rejects requests without the secret token", async () => {
    const res = await request(app).post(TELEGRAM_WEBHOOK_PATH).send(msg("hi"));
    expect(res.status).toBe(401);
    const wrong = await request(app).post(TELEGRAM_WEBHOOK_PATH).set("X-Telegram-Bot-Api-Secret-Token", "nope").send(msg("hi"));
    expect(wrong.status).toBe(401);
    expect(handled).toHaveLength(0);
  });

  it("accepts with the secret and hands the update to the bot", async () => {
    const res = await request(app).post(TELEGRAM_WEBHOOK_PATH).set("X-Telegram-Bot-Api-Secret-Token", secret).send(msg("hi"));
    expect(res.status).toBe(200);
    expect(handled).toHaveLength(1);
  });

  it("is not exposed when no bot is configured", async () => {
    const plain = createApp({ checkDb: async () => true });
    expect((await request(plain).post(TELEGRAM_WEBHOOK_PATH).send({})).status).toBe(404);
  });
});
