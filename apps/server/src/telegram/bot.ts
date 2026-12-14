import { metrics } from "../lib/metrics.js";
import type { FEEDBACK_KINDS } from "@sf/shared";
type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
import type { PrismaClient, User } from "@prisma/client";
import { MAX_MESSAGE_LENGTH, MEMORY_MAX_LENGTH, TimeOfDay, type Preferences } from "@sf/shared";
import { characterProfile } from "../character/profile.js";
import type { ChatService } from "../chat/service.js";
import { HttpError } from "../lib/errors.js";
import type { PreferencesService } from "../proactive/preferences.js";
import { PERSONALIZATION_NOTICE } from "../proactive/preferences.js";
import type { ProactiveChannel } from "../proactive/scheduler.js";
import { isTelegramUnreachable, type TelegramApi } from "./client.js";

/** Minimal shape of a Telegram Update that we handle. */
export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string };
    from?: { id: number; first_name?: string; is_bot?: boolean };
    text?: string;
  };
}

const name = characterProfile.name;

/** Shown in Telegram's command menu (registered on boot). */
export const BOT_COMMANDS = [
  { command: "settings", description: "Your good morning/night, quiet hours and timezone" },
  { command: "morning", description: "Set good-morning time, e.g. /morning 08:30 or off" },
  { command: "night", description: "Set good-night time, e.g. /night 22:30 or off" },
  { command: "quiet", description: "Quiet hours, e.g. /quiet 23:30-07:30 or off" },
  { command: "timezone", description: "Your timezone, e.g. /timezone Asia/Kolkata" },
  { command: "checkins", description: "Occasional check-ins: /checkins on or off" },
  { command: "pause", description: "Pause all messages she starts" },
  { command: "resume", description: "Resume messages she starts" },
  { command: "memories", description: "What she remembers about you" },
  { command: "remember", description: "Save a fact, e.g. /remember my exam is on Friday" },
  { command: "forget", description: "Delete a memory: /forget 2 or /forget all" },
  { command: "suggestions", description: "Things she thinks she learned; keep or discard" },
  { command: "personalization", description: "Let her suggest memories from chats: on or off" },
  { command: "style", description: "Reply style: /style shorter, longer, more playful, language hinglish..." },
  { command: "relationship", description: "Where things stand between you" },
  { command: "slow_down", description: "Take things one step slower" },
  { command: "reset_relationship", description: "Start over from getting to know each other" },
  { command: "delete", description: "Delete your account and all chat history" },
  { command: "help", description: "All commands" },
];

const TEXT = {
  welcome: (first: string) =>
    `Hii ${first}! Main ${name} hoon 😊 Tumse baat karke achha lagega. Batao, aaj ka din kaisa raha?\n\n` +
    `(${name} is an AI companion. I'll send a good-morning and good-night message on India time by default. ` +
    `Change or turn them off with /settings. All commands: /help)`,
  help: () =>
    `Just message me like you'd text a friend 🙂\n\n` + BOT_COMMANDS.map((c) => `/${c.command} – ${c.description}`).join("\n"),
  deleted: "Done. Tumhara account aur saari chat delete ho gayi. Agar kabhi wapas aana ho, bas /start bhejna 🙂",
  notText: "Abhi main sirf text padh sakti hoon 😅 Type karke bhejo na?",
  tooLong: `Itna lamba message! 😄 Thoda chhota karke bhejo (max ${MAX_MESSAGE_LENGTH} characters).`,
  groupOnly: "I only chat in private messages. Message me directly 🙂",
  busy: "Sorry, abhi reply nahi kar paa rahi. Thodi der mein phir try karna?",
  error: "Oops, kuch gadbad ho gayi 😅 Ek baar phir bhejo? Agar phir bhi na chale to thodi der baad try karna.",
  limit: "Aaj bahut baatein ho gayi 😄 Kal phir milte hain? (daily message limit reached)",
};

function describeSettings(p: Preferences): string {
  const n = p.notifications;
  const onOff = (b: boolean) => (b ? "on" : "off");
  return [
    `⚙️ Your settings`,
    `Messages she starts: ${n.enabled ? "on" : "paused (/resume)"}`,
    `Good morning: ${n.morningTime ?? "off"}`,
    `Good night: ${n.nightTime ?? "off"}`,
    `Check-ins: ${onOff(n.checkIns)} (at most one a day)`,
    `Quiet hours: ${p.quietHours ? `${p.quietHours.start}–${p.quietHours.end}` : "off"}`,
    `Timezone: ${p.timezone}`,
    `Max per day: ${n.maxPerDay}`,
    `Memory suggestions from chats: ${p.personalization ? "on" : "off"} (/personalization)`,
    ``,
    `She never sends more than 2 messages in a row without hearing from you.`,
    `Change: /morning 08:30 · /night off · /quiet 23:30-07:30 · /timezone Asia/Kolkata · /checkins off · /pause`,
  ].join("\n");
}

/**
 * Handles Telegram updates. Every Telegram user gets their own account (linked by telegram_id) and goes
 * through the same ChatService as the website: same character, memory, relationship engine, limits and LLM.
 */
export function telegramBot(deps: { prisma: PrismaClient; chat: ChatService; prefs: PreferencesService; api: TelegramApi }) {
  const { prisma, chat, prefs, api } = deps;

  // Telegram re-sends an update if our webhook fails; remember recent ids to avoid double replies.
  const seen = new Set<number>();
  const remember = (id: number) => {
    seen.add(id);
    if (seen.size > 1000) seen.delete(seen.values().next().value!);
  };

  async function userFor(from: { id: number; first_name?: string }) {
    const telegramId = String(from.id);
    return prisma.user.upsert({
      where: { telegramId },
      update: {},
      create: { telegramId, displayName: (from.first_name ?? "friend").slice(0, 40) },
    });
  }

  async function memoryList(user: User): Promise<string> {
    const list = await chat.memories.list(user.id);
    if (!list.length) return "Abhi tak tumne mujhe kuch yaad rakhne ko nahi bola. Try: /remember my exam is on Friday";
    return `🧠 Things you asked me to remember:\n${list.map((m, i) => `${i + 1}. ${m.text}`).join("\n")}\n\nDelete one: /forget 2 · all: /forget all`;
  }

  /** Returns the reply text for a command, or null if it isn't one we know. */
  /** /style: view or change reply style. Every change is a user-confirmed profile update. */
  async function styleCommand(arg: string, user: User): Promise<string> {
    const a = arg.toLowerCase().replace(/\s+/g, " ").trim();
    const p = await chat.profiles.get(user.id);
    const show = (pr: typeof p.preferences) =>
      `Language: ${pr.language}\nLength: ${pr.responseLength}\nHumour: ${pr.humour < 0.35 ? "low" : pr.humour > 0.65 ? "high" : "medium"}\nRomance: ${pr.romance}`;
    const feedback: Record<string, FeedbackKind> = {
      shorter: "too_long", longer: "too_short", "more playful": "more_playful", "less playful": "less_playful",
      "more romantic": "more_romantic", "less romantic": "less_romantic",
    };
    let updated;
    if (feedback[a]) updated = (await chat.profiles.feedback(user.id, { kind: feedback[a]! })).profile;
    else if (/^language (auto|english|hinglish|hindi)$/.test(a)) updated = await chat.profiles.update(user.id, { language: a.split(" ")[1] as never }, "telegram_command");
    else if (/^romance (off|subtle|normal)$/.test(a)) updated = await chat.profiles.update(user.id, { romance: a.split(" ")[1] as never }, "telegram_command");
    else if (/^length (short|medium|long)$/.test(a)) updated = await chat.profiles.update(user.id, { responseLength: a.split(" ")[1] as never }, "telegram_command");
    else if (a) return "Try: /style shorter, longer, more playful, less playful, more romantic, less romantic, language english|hinglish|hindi|auto, length short|medium|long, romance off|subtle|normal";
    if (!updated) return `Your reply style:\n${show(p.preferences)}\n\nChange it with e.g. /style shorter or /style language hinglish`;
    return `Done 🙂 Reply style now:\n${show(updated.preferences)}`;
  }

  async function command(cmd: string, arg: string, user: User): Promise<string | null> {
    const setTime = async (field: "morningTime" | "nightTime", label: string) => {
      if (/^off$/i.test(arg)) {
        await prefs.update(user.id, { notifications: { [field]: null } });
        return `${label} messages turned off.`;
      }
      const t = arg.replace(/\./g, ":").replace(/^(\d):/, "0$1:");
      if (!TimeOfDay.safeParse(t).success) return `Send a 24-hour time, e.g. /${field === "morningTime" ? "morning 08:30" : "night 22:30"}, or "off".`;
      const p = await prefs.update(user.id, { notifications: { [field]: t, enabled: true } });
      const quiet = p.quietHours;
      const warn = quiet ? `\n(Heads up: nothing is sent during quiet hours ${quiet.start}–${quiet.end}.)` : "";
      return `Done! ${label} at ${t} (${p.timezone}).${warn}`;
    };

    switch (cmd) {
      case "/start": {
        await prefs.update(user.id, { notifications: { enabled: true } });
        return TEXT.welcome(user.displayName);
      }
      case "/help":
        return TEXT.help();
      case "/settings":
        return describeSettings(await prefs.get(user.id));
      case "/morning":
        return setTime("morningTime", "Good-morning");
      case "/night":
        return setTime("nightTime", "Good-night");
      case "/quiet": {
        if (/^off$/i.test(arg)) {
          await prefs.update(user.id, { quietHours: null });
          return "Quiet hours turned off.";
        }
        const m = arg.match(/^(\d{1,2}[:.]\d{2})\s*[-–to ]+\s*(\d{1,2}[:.]\d{2})$/i);
        const norm = (x: string) => x.replace(".", ":").replace(/^(\d):/, "0$1:");
        if (!m || !TimeOfDay.safeParse(norm(m[1]!)).success || !TimeOfDay.safeParse(norm(m[2]!)).success) {
          return "Send it like /quiet 23:30-07:30, or /quiet off.";
        }
        const p = await prefs.update(user.id, { quietHours: { start: norm(m[1]!), end: norm(m[2]!) } });
        return `Quiet hours set: ${p.quietHours!.start}–${p.quietHours!.end}. I won't message you then.`;
      }
      case "/timezone": {
        if (!arg) return `Your timezone is ${(await prefs.get(user.id)).timezone}. Change it like /timezone Europe/London`;
        try {
          const p = await prefs.update(user.id, { timezone: arg });
          return `Timezone set to ${p.timezone}.`;
        } catch (err) {
          if (err instanceof HttpError) return err.message;
          throw err;
        }
      }
      case "/checkins": {
        if (!/^(on|off)$/i.test(arg)) return "Use /checkins on or /checkins off.";
        const on = /^on$/i.test(arg);
        await prefs.update(user.id, { notifications: { checkIns: on } });
        return on ? "Check-ins on (at most one a day) 🙂" : "Check-ins off. Good morning and good night stay as they are.";
      }
      case "/pause":
        await prefs.update(user.id, { notifications: { enabled: false } });
        return "Paused. I won't start any messages until you send /resume. You can still chat anytime 🙂";
      case "/resume":
        await prefs.update(user.id, { notifications: { enabled: true } });
        return "Resumed! Good morning and good night are back on 🌞🌙";
      case "/memories":
        return memoryList(user);
      case "/remember": {
        if (!arg) return "Tell me what to remember, e.g. /remember my sister's birthday is 3 March";
        if (arg.length > MEMORY_MAX_LENGTH) return `That's a bit long; keep it under ${MEMORY_MAX_LENGTH} characters.`;
        try {
          await chat.memories.add(user.id, arg, "telegram_command");
          return "Yaad rakh liya ✅ (see /memories)";
        } catch (err) {
          if (err instanceof HttpError) return err.message;
          throw err;
        }
      }
      case "/forget": {
        if (/^all$/i.test(arg)) {
          const n = await chat.memories.clear(user.id);
          return `Done, deleted ${n} ${n === 1 ? "memory" : "memories"}.`;
        }
        const idx = Number(arg);
        const list = await chat.memories.list(user.id);
        if (!Number.isInteger(idx) || idx < 1 || idx > list.length) return `Send the number from /memories, e.g. /forget 1, or /forget all.`;
        await chat.memories.remove(user.id, list[idx - 1]!.id);
        return `Forgot: "${list[idx - 1]!.text}"`;
      }
      case "/style":
        return styleCommand(arg, user);
      case "/personalization": {
        if (!/^(on|off)$/i.test(arg)) {
          return (
            "When on, I occasionally suggest things to remember from our chats (like your favourite food). " +
            "Nothing is saved unless you keep it, and passing moods or sensitive details are never suggested. " +
            "Use /personalization on or /personalization off."
          );
        }
        const on = /^on$/i.test(arg);
        await prefs.update(user.id, { personalization: on });
        return on ? "On. I'll suggest things to remember; you decide with /suggestions." : "Off. I'll only remember what you ask me to.";
      }
      case "/suggestions": {
        const list = await chat.candidates.list(user.id);
        if (!list.length) return "No suggestions right now. (Turn them on with /personalization on.)";
        return (
          `💡 Things I think I learned. Keep or discard:\n` +
          list.map((c, i) => `${i + 1}. ${c.text}${c.replacesMemoryText ? ` (replaces "${c.replacesMemoryText}")` : ""}`).join("\n") +
          `\n\nKeep: /keep 1 · Discard: /discard 1`
        );
      }
      case "/keep":
      case "/discard": {
        const list = await chat.candidates.list(user.id);
        const idx = Number(arg);
        if (!Number.isInteger(idx) || idx < 1 || idx > list.length) return `Send the number from /suggestions, e.g. ${cmd} 1.`;
        const c = list[idx - 1]!;
        if (cmd === "/keep") {
          await chat.candidates.confirm(user.id, c.id);
          return `Saved ✅ "${c.text}" (see /memories)`;
        }
        await chat.candidates.reject(user.id, c.id);
        return `Discarded. I won't suggest "${c.text}" again.`;
      }
      case "/relationship": {
        const info = await chat.relationship.info(user.id);
        return `${info.explanation}\n\nOptions: /slow_down · /reset_relationship · ${info.paused ? "/resume_progress" : "/pause_progress"}`;
      }
      case "/slow_down": {
        const info = await chat.relationship.slowDown(user.id);
        return `Of course 🙂 We'll take it slower. ${info.explanation}`;
      }
      case "/pause_progress": {
        const info = await chat.relationship.setPaused(user.id, true);
        return `Okay, we'll keep things as they are. ${info.explanation}`;
      }
      case "/resume_progress": {
        const info = await chat.relationship.setPaused(user.id, false);
        return info.explanation;
      }
      case "/reset_relationship": {
        const info = await chat.relationship.reset(user.id);
        return `Fresh start 🙂 ${info.explanation} (Your memories and chat history are kept; use /forget all or /delete for those.)`;
      }
      default:
        return null;
    }
  }

  /** Outcome of the most recent update, for /health. Labels and error reasons only, never message text. */
  const last = { at: null as string | null, outcome: null as string | null, error: null as string | null, updates: 0 };
  const mark = (outcome: string, err?: unknown) => {
    if (outcome !== "pending") metrics.inc(`telegram.${outcome}`);
    last.at = new Date().toISOString();
    last.outcome = outcome;
    const e = err as (Error & { code?: string; details?: { reason?: string }; cause?: { code?: string } }) | undefined;
    last.error = e ? [e.name, e.code, e.message, e.details?.reason, e.cause?.code].filter(Boolean).join(": ").slice(0, 300) : null;
  };

  return {
    stats: () => ({ lastUpdateAt: last.at, lastOutcome: last.outcome, lastFailure: last.error, updatesHandled: last.updates }),
    /**
     * Handles one update. Whatever goes wrong, the user always gets an answer: unexpected errors are logged
     * (metadata only) and answered with a short apology instead of silence.
     */
    async handleUpdate(update: TelegramUpdate): Promise<void> {
      if (seen.has(update.update_id)) return;
      remember(update.update_id);
      const chatId = update.message?.chat?.id;
      last.updates++;
      try {
        await handle(update);
        if (last.outcome === "pending") mark("replied");
      } catch (err) {
        mark("failed", err);
        console.error(`[telegram] update ${update.update_id} failed: ${(err as Error)?.name ?? "Error"}: ${(err as Error)?.message}`);
        if (chatId !== undefined && update.message?.chat?.type === "private" && !update.message.from?.is_bot) {
          await api.sendMessage(chatId, TEXT.error).catch((e) => {
            mark("failed_and_apology_failed", e);
            console.error("[telegram] could not send error reply:", (e as Error).message);
          });
        }
      }
    },
  };

  async function handle(update: TelegramUpdate): Promise<void> {
    {

      const msg = update.message;
      if (!msg?.from || msg.from.is_bot) return;
      const chatId = msg.chat.id;

      if (msg.chat.type !== "private") return api.sendMessage(chatId, TEXT.groupOnly);
      if (typeof msg.text !== "string") return api.sendMessage(chatId, TEXT.notText);

      const text = msg.text.trim();
      if (text.startsWith("/")) {
        const [rawCmd, ...rest] = text.split(/\s+/);
        const cmd = rawCmd!.split("@")[0]!.toLowerCase();
        const arg = rest.join(" ").trim();
        if (cmd === "/delete") {
          const existing = await prisma.user.findUnique({ where: { telegramId: String(msg.from.id) } });
          await prisma.user.deleteMany({ where: { telegramId: String(msg.from.id) } });
          if (existing) await chat.cache.forgetUser(existing.id);
          return api.sendMessage(chatId, TEXT.deleted);
        }
        const user = await userFor(msg.from);
        const reply = await command(cmd, arg, user);
        if (reply !== null) return api.sendMessage(chatId, reply);
        return api.sendMessage(chatId, "Ye command mujhe nahi aati 😅 /help dekh lo.");
      }

      const user = await userFor(msg.from);
      if (!text) return;
      if (text.length > MAX_MESSAGE_LENGTH) return api.sendMessage(chatId, TEXT.tooLong);

      await api.sendTyping(chatId).catch(() => {});
      // Telegram's typing indicator lasts ~5s; refresh it while the LLM thinks.
      const typing = setInterval(() => api.sendTyping(chatId).catch(() => {}), 4500);
      mark("pending");
      try {
        const convo = await chat.getOrCreateConversation(user.id);
        const { reply } = await chat.sendMessage(user.id, convo.id, text);
        await api.sendMessage(chatId, reply.content);
        // One-time notice that personalization is on (best effort; never blocks the chat).
        if (user.personalizationEnabled && !user.personalizationNoticeAt) {
          await api
            .sendMessage(chatId, PERSONALIZATION_NOTICE)
            .then(() => prefs.ackPersonalizationNotice(user.id))
            .catch((e) => console.warn("[telegram] personalization notice failed:", (e as Error).message));
        }
      } catch (err) {
        if (err instanceof HttpError && err.code === "daily_limit_reached") {
          mark("daily_limit");
          return api.sendMessage(chatId, TEXT.limit);
        }
        if (err instanceof HttpError && err.code.startsWith("llm_")) {
          mark("llm_error", err);
          return api.sendMessage(chatId, TEXT.busy);
        }
        throw err;
      } finally {
        clearInterval(typing);
      }
    }
  }
}

export type TelegramBot = ReturnType<typeof telegramBot>;

/** Delivers app-initiated messages over Telegram. In a private chat, chat id == user id. */
export function telegramChannel(api: TelegramApi): ProactiveChannel {
  return {
    async deliver(user, text) {
      if (!user.telegramId) throw new Error("no telegram id");
      await api.sendMessage(user.telegramId, text);
    },
    isUnreachable: isTelegramUnreachable,
  };
}
