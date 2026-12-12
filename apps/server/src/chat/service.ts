import type { Message, PrismaClient } from "@prisma/client";
import type { ChatMessage } from "@sf/shared";
import { CHARACTER_ID, characterProfile } from "../character/profile.js";
import { generateWithRetry, LlmError, type LlmProvider } from "../llm/index.js";
import { HttpError } from "../lib/errors.js";
import { buildSystemPrompt, cleanReply, recentTurns } from "./prompt.js";

export const toChatMessage = (m: Message): ChatMessage => ({
  id: m.id,
  role: m.role,
  content: m.content,
  createdAt: m.createdAt.toISOString(),
});

export interface ChatDeps {
  prisma: PrismaClient;
  llm: LlmProvider;
  historyTurns: number;
  /** Max messages a user can send in any rolling 24 hours (protects LLM spend). */
  dailyMessageLimit?: number;
  retryBackoffMs?: number;
}

/** Makes sure the fixed character row exists. Safe to call on every boot. */
export async function ensureCharacter(prisma: PrismaClient) {
  const { id, name, description, interests, opinions, speakingStyle } = characterProfile;
  await prisma.character.upsert({
    where: { id },
    update: { name, description, interests, personalityConfig: { opinions, speakingStyle } },
    create: { id, name, description, interests, personalityConfig: { opinions, speakingStyle } },
  });
}

export function chatService({ prisma, llm, historyTurns, dailyMessageLimit = 100, retryBackoffMs }: ChatDeps) {
  async function getOwnedConversation(userId: string, conversationId: string) {
    const convo = await prisma.conversation.findFirst({
      where: { id: conversationId, userId },
      include: { user: true },
    });
    if (!convo) throw new HttpError(404, "conversation_not_found", "Conversation not found");
    return convo;
  }

  async function reply(convo: { id: string; user: { displayName: string } }): Promise<ChatMessage> {
    const history = await prisma.message.findMany({
      where: { conversationId: convo.id, role: { in: ["user", "assistant"] } },
      orderBy: { createdAt: "desc" },
      take: historyTurns,
    });
    const turns = recentTurns(
      history.reverse().map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
      historyTurns,
    );
    if (!turns.length || turns.at(-1)!.role !== "user") {
      throw new HttpError(409, "nothing_to_reply", "The last message already has a reply");
    }

    const started = Date.now();
    let result;
    try {
      result = await generateWithRetry(llm, { system: buildSystemPrompt({ userDisplayName: convo.user.displayName }), messages: turns }, 1, retryBackoffMs);
    } catch (err) {
      if (err instanceof LlmError) {
        // Log metadata only, never prompt or message content.
        console.warn(`[llm] provider=${llm.name} kind=${err.kind} ms=${Date.now() - started} detail=${JSON.stringify(err.detail ?? "")}`);
        const status = err.kind === "timeout" ? 504 : err.kind === "rate_limited" ? 503 : 502;
        // `reason` is the provider's status (e.g. "429 RESOURCE_EXHAUSTED"); it helps diagnose without server logs.
        throw new HttpError(status, `llm_${err.kind}`, "She couldn't reply right now. Please try again.", { reason: err.detail });
      }
      throw err;
    }
    const text = cleanReply(result.text);
    if (!text) throw new HttpError(502, "llm_malformed_response", "She couldn't reply right now. Please try again.");
    console.info(`[llm] provider=${llm.name} model=${result.model} ms=${Date.now() - started}`);

    const saved = await prisma.message.create({
      data: { conversationId: convo.id, role: "assistant", content: text, providerModel: result.model },
    });
    await prisma.conversation.update({ where: { id: convo.id }, data: { updatedAt: new Date() } });
    return toChatMessage(saved);
  }

  return {
    async getOrCreateConversation(userId: string) {
      const existing = await prisma.conversation.findFirst({
        where: { userId, characterId: CHARACTER_ID },
        orderBy: { createdAt: "asc" },
      });
      const convo = existing ?? (await prisma.conversation.create({ data: { userId, characterId: CHARACTER_ID } }));
      return { id: convo.id, characterName: characterProfile.name, createdAt: convo.createdAt.toISOString() };
    },

    async listMessages(userId: string, conversationId: string) {
      await getOwnedConversation(userId, conversationId);
      const rows = await prisma.message.findMany({
        where: { conversationId, role: { in: ["user", "assistant"] } },
        orderBy: { createdAt: "asc" },
        take: 200,
      });
      return rows.map(toChatMessage);
    },

    async sendMessage(userId: string, conversationId: string, content: string) {
      const convo = await getOwnedConversation(userId, conversationId);
      const sentToday = await prisma.message.count({
        where: { role: "user", conversation: { userId }, createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
      });
      if (sentToday >= dailyMessageLimit) {
        throw new HttpError(429, "daily_limit_reached", "You've reached today's message limit. Try again tomorrow.");
      }
      const userMessage = toChatMessage(await prisma.message.create({ data: { conversationId, role: "user", content } }));
      return { userMessage, reply: await reply(convo) };
    },

    async retry(userId: string, conversationId: string) {
      const convo = await getOwnedConversation(userId, conversationId);
      return { reply: await reply(convo) };
    },
  };
}

export type ChatService = ReturnType<typeof chatService>;
