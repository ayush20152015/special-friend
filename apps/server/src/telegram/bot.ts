import type { PrismaClient } from "@prisma/client";
import { MAX_MESSAGE_LENGTH } from "@sf/shared";
import { characterProfile } from "../character/profile.js";
import type { ChatService } from "../chat/service.js";
import { HttpError } from "../lib/errors.js";
import type { TelegramApi } from "./client.js";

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

const TEXT = {
  welcome: (first: string) =>
    `Hii ${first}! Main ${name} hoon 😊 Tumse baat karke achha lagega. Batao, aaj ka din kaisa raha?\n\n` +
    `(${name} is an AI companion. Type /help for commands.)`,
  help:
    `Just message me like you'd text a friend.\n\n` +
    `/start – say hi\n/help – this message\n/delete – delete your account and our whole chat history`,
  deleted: "Done. Tumhara account aur saari chat delete ho gayi. Agar kabhi wapas aana ho, bas /start bhejna 🙂",
  notText: "Abhi main sirf text padh sakti hoon 😅 Type karke bhejo na?",
  tooLong: `Itna lamba message! 😄 Thoda chhota karke bhejo (max ${MAX_MESSAGE_LENGTH} characters).`,
  groupOnly: "I only chat in private messages. Message me directly 🙂",
  busy: "Sorry, abhi reply nahi kar paa rahi. Thodi der mein phir try karna?",
};

/**
 * Handles one Telegram update. Every Telegram user gets their own account (linked by telegram_id)
 * and goes through the same ChatService as the website: same character, history, limits and LLM.
 */
export function telegramBot(deps: { prisma: PrismaClient; chat: ChatService; api: TelegramApi }) {
  const { prisma, chat, api } = deps;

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

  return {
    async handleUpdate(update: TelegramUpdate): Promise<void> {
      if (seen.has(update.update_id)) return;
      remember(update.update_id);

      const msg = update.message;
      if (!msg?.from || msg.from.is_bot) return;
      const chatId = msg.chat.id;

      if (msg.chat.type !== "private") return api.sendMessage(chatId, TEXT.groupOnly);
      if (typeof msg.text !== "string") return api.sendMessage(chatId, TEXT.notText);

      const text = msg.text.trim();
      const command = text.startsWith("/") ? text.split(/[\s@]/)[0]!.toLowerCase() : null;

      if (command === "/delete") {
        await prisma.user.deleteMany({ where: { telegramId: String(msg.from.id) } });
        return api.sendMessage(chatId, TEXT.deleted);
      }

      const user = await userFor(msg.from);
      if (command === "/start") return api.sendMessage(chatId, TEXT.welcome(user.displayName));
      if (command === "/help") return api.sendMessage(chatId, TEXT.help);
      if (!text) return;
      if (text.length > MAX_MESSAGE_LENGTH) return api.sendMessage(chatId, TEXT.tooLong);

      await api.sendTyping(chatId).catch(() => {});
      // Telegram's typing indicator lasts ~5s; refresh it while the LLM thinks.
      const typing = setInterval(() => api.sendTyping(chatId).catch(() => {}), 4500);
      try {
        const convo = await chat.getOrCreateConversation(user.id);
        const { reply } = await chat.sendMessage(user.id, convo.id, text);
        await api.sendMessage(chatId, reply.content);
      } catch (err) {
        if (err instanceof HttpError && err.code === "daily_limit_reached") {
          return api.sendMessage(chatId, "Aaj bahut baatein ho gayi 😄 Kal phir milte hain? (daily message limit reached)");
        }
        if (err instanceof HttpError && err.code.startsWith("llm_")) return api.sendMessage(chatId, TEXT.busy);
        throw err;
      } finally {
        clearInterval(typing);
      }
    },
  };
}

export type TelegramBot = ReturnType<typeof telegramBot>;
