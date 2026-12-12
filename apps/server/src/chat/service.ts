import { metrics } from "../lib/metrics.js";
import type { Message, PrismaClient, User } from "@prisma/client";
import type { ChatMessage } from "@sf/shared";
import { CHARACTER_ID, characterProfile } from "../character/profile.js";
import { generateWithRetry, LlmError, type LlmProvider, type LlmMessage } from "../llm/index.js";
import { HttpError } from "../lib/errors.js";
import { relationshipMemory } from "../memory/relationshipMemory.js";
import { explicitRememberRequest, userMemoryService } from "../memory/userMemory.js";
import { candidateService } from "../memory/candidates.js";
import { relationshipService } from "../relationship/service.js";
import type { MessageSignals } from "../relationship/signals.js";
import { analyzeMessage } from "../relationship/signals.js";
import { noCache, type Cache, type CachedMessage } from "../cache/cache.js";
import type { EmbeddingProvider } from "../embeddings/types.js";
import { assembleContext, type ContextDeps } from "./context.js";
import { rulesBehaviour, type BehaviourController } from "../behaviour/controller.js";
import { behaviourProfileService } from "../behaviour/profile.js";
import { cleanReply, recentTurns } from "./prompt.js";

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
  /** Injectable for tests. */
  rng?: () => number;
  clock?: () => Date;
  /** Redis cache for recent turns; defaults to none (Postgres only). */
  cache?: Cache;
  /** Semantic retrieval; null/undefined = keyword retrieval only. */
  embedder?: EmbeddingProvider | null;
  /** Behaviour Controller; defaults to the rules controller. */
  behaviour?: BehaviourController;
}

const BUSY = "She couldn't reply right now. Please try again.";

/** Maps provider failures to API errors; logs metadata only, never content. */
export function llmHttpError(err: LlmError, provider: string, startedAt: number): HttpError {
  console.warn(`[llm] provider=${provider} kind=${err.kind} ms=${Date.now() - startedAt} detail=${JSON.stringify(err.detail ?? "")}`);
  const status = err.kind === "timeout" ? 504 : err.kind === "rate_limited" ? 503 : 502;
  return new HttpError(status, `llm_${err.kind}`, BUSY, { reason: err.detail });
}

export function chatService(deps: ChatDeps) {
  const { prisma, llm, historyTurns, dailyMessageLimit = 100, retryBackoffMs } = deps;
  const rng = deps.rng ?? Math.random;
  const clock = deps.clock ?? (() => new Date());
  const cache = deps.cache ?? noCache();

  const memories = userMemoryService(prisma, deps.embedder ?? null);
  const candidates = candidateService(prisma, memories, clock);
  const events = relationshipMemory(prisma);
  const relationship = relationshipService(prisma, events);
  const behaviour = deps.behaviour ?? rulesBehaviour();
  const profiles = behaviourProfileService(prisma, cache, clock);
  const contextDeps: ContextDeps = { prisma, memories, events, relationship, rng, behaviour, profiles };

  // Background work (summaries). Tracked so tests and shutdown can wait for it.
  const pending = new Set<Promise<unknown>>();
  const background = (p: Promise<unknown>) => {
    const tracked = p.catch(() => {}).finally(() => pending.delete(tracked));
    pending.add(tracked);
  };

  async function getOwnedConversation(userId: string, conversationId: string) {
    const convo = await prisma.conversation.findFirst({ where: { id: conversationId, userId }, include: { user: true } });
    if (!convo) throw new HttpError(404, "conversation_not_found", "Conversation not found");
    return convo;
  }

  const toCached = (m: Message): CachedMessage => ({
    id: m.id,
    conversationId: m.conversationId,
    role: m.role as "user" | "assistant",
    content: m.content,
    createdAt: m.createdAt.toISOString(),
  });

  /** Postgres first (source of truth), then the cache. A cache failure never loses the message. */
  async function saveMessage(userId: string, data: Parameters<typeof prisma.message.create>[0]["data"]) {
    const row = await prisma.message.create({ data });
    await cache.appendRecent(userId, toCached(row));
    return row;
  }

  /** Recent turns: Redis when warm, otherwise Postgres (and refill the cache). */
  async function history(userId: string, conversationId: string): Promise<LlmMessage[]> {
    let recent = await cache.getRecent(userId, conversationId);
    if (!recent) {
      const version = await cache.recentVersion(userId);
      const rows = await prisma.message.findMany({
        where: { conversationId, role: { in: ["user", "assistant"] } },
        orderBy: { createdAt: "desc" },
        take: Math.max(historyTurns, cache.config.recentMax),
      });
      recent = rows.reverse().map(toCached);
      await cache.fillRecent(userId, version, recent);
    }
    return recentTurns(
      recent.slice(-historyTurns).map((m) => ({ role: m.role, content: m.content })),
      historyTurns,
    );
  }

  async function reply(
    convo: { id: string; user: User },
    turn: { message: string; signals: MessageSignals; gapHours: number | null; notes: string[] },
  ): Promise<ChatMessage> {
    const turns = await history(convo.user.id, convo.id);
    if (!turns.length || turns.at(-1)!.role !== "user") {
      throw new HttpError(409, "nothing_to_reply", "The last message already has a reply");
    }
    const now = clock();
    const ctx = await assembleContext(contextDeps, {
      user: convo.user,
      ...turn,
      now,
      context: turns.slice(-7).map((t) => ({ role: t.role as "user" | "assistant", content: t.content })),
    });
    console.info(`[mood] tone=${ctx.tone} reason="${ctx.moodReason}"${ctx.offeredLoreId ? ` lore=${ctx.offeredLoreId}` : ""}`);
    if (ctx.behaviour) {
      const b = ctx.behaviour;
      metrics.inc("behaviour.predicted");
      metrics.inc(`behaviour.intent.${b.signals.response_intent}`);
      if (b.signals.fallback) metrics.inc("behaviour.fallback");
      for (const rule of b.applied) metrics.inc(`policy.${rule}`);
      console.info(`[behaviour] controller=${b.controller} model=${b.signals.model_version} intent=${b.signals.response_intent} fallback=${b.signals.fallback} applied=${b.applied.join(",") || "-"}`);
    }

    const started = Date.now();
    let result;
    try {
      metrics.inc("llm.request");
      result = await generateWithRetry(llm, { system: ctx.system, messages: turns }, 1, retryBackoffMs);
      metrics.time("llm.latency", Date.now() - started);
    } catch (err) {
      metrics.inc("llm.error");
      if (err instanceof LlmError) metrics.inc(`llm.error.${err.kind}`);
      if (err instanceof LlmError) throw llmHttpError(err, llm.name, started);
      throw err;
    }
    const text = cleanReply(result.text);
    if (!text) throw new HttpError(502, "llm_malformed_response", BUSY);
    console.info(`[llm] provider=${llm.name} model=${result.model} ms=${Date.now() - started}`);

    const saved = await saveMessage(convo.user.id, {
      conversationId: convo.id,
      role: "assistant",
      content: text,
      providerModel: result.model,
      ...(ctx.behaviour
        ? {
            behaviour: {
              model_version: ctx.behaviour.signals.model_version,
              controller: ctx.behaviour.controller,
              response_intent: ctx.behaviour.signals.response_intent,
              confidence: ctx.behaviour.signals.confidence,
              fallback: ctx.behaviour.signals.fallback,
              applied: ctx.behaviour.applied,
              profile_version: ctx.behaviour.profileVersion,
            },
          }
        : {}),
    });
    await prisma.conversation.update({ where: { id: convo.id }, data: { updatedAt: now } });

    // Bookkeeping owned by application logic: lore reveal history, cooldowns, mood, summary counter.
    const key = { userId_characterId: { userId: convo.user.id, characterId: CHARACTER_ID } };
    if (ctx.offeredLoreId) {
      await prisma.loreReveal
        .create({
          data: {
            userId: convo.user.id,
            characterId: CHARACTER_ID,
            loreId: ctx.offeredLoreId,
            revealedAt: now,
            contextSummary: `Offered during a ${ctx.tone} reply`,
          },
        })
        .catch(() => {}); // unique (user, lore): already recorded
    }
    await prisma.relationshipState.update({
      where: key,
      data: {
        lastMood: ctx.tone,
        messagesSinceSummary: { increment: 2 },
        ...(ctx.offeredLoreId ? { lastLoreAt: now, turnsSinceLore: 0 } : { turnsSinceLore: { increment: 1 } }),
      },
    });
    background(events.maybeSummarize(convo.user.id, convo.id, llm));
    return toChatMessage(saved);
  }

  return {
    prisma,
    memories,
    candidates,
    events,
    relationship,
    contextDeps,
    profiles,
    behaviour,
    cache,
    /** Resolves when background work (summaries) has finished. */
    idle: () => Promise.all([...pending]),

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
        orderBy: { createdAt: "desc" },
        take: 200,
      });
      return rows.reverse().map(toChatMessage);
    },

    async sendMessage(userId: string, conversationId: string, content: string) {
      const convo = await getOwnedConversation(userId, conversationId);
      const now = clock();
      const sentToday = await prisma.message.count({
        where: { role: "user", conversation: { userId }, createdAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) } },
      });
      if (sentToday >= dailyMessageLimit) {
        throw new HttpError(429, "daily_limit_reached", "You've reached today's message limit. Try again tomorrow.");
      }

      const notes: string[] = [];
      const toRemember = explicitRememberRequest(content);
      if (toRemember) {
        try {
          await memories.add(userId, toRemember);
          notes.push(`You just saved this to your memory of the user because they asked: "${toRemember}". Confirm briefly and naturally.`);
        } catch (err) {
          if (err instanceof HttpError && err.code === "memory_rejected") {
            notes.push("They asked you to remember something that looks like a password, OTP or ID number. Kindly say you won't store that, for their safety.");
          } else throw err;
        }
      }

      const previous = await prisma.message.findFirst({
        where: { conversationId, role: "user" },
        orderBy: { createdAt: "desc" },
      });
      const gapHours = previous ? (now.getTime() - previous.createdAt.getTime()) / 3_600_000 : null;

      const userMessage = toChatMessage(await saveMessage(userId, { conversationId, role: "user", content, createdAt: now }));
      const { signals } = await relationship.onUserMessage(userId, content, now, convo.user.timezone);
      return { userMessage, reply: await reply(convo, { message: content, signals, gapHours, notes }) };
    },

    async retry(userId: string, conversationId: string) {
      const convo = await getOwnedConversation(userId, conversationId);
      const last = await prisma.message.findFirst({ where: { conversationId, role: "user" }, orderBy: { createdAt: "desc" } });
      const message = last?.content ?? "";
      return { reply: await reply(convo, { message, signals: analyzeMessage(message), gapHours: null, notes: [] }) };
    },

    /** Stores an app-initiated message (good morning etc.) in the user's conversation. */
    async addProactiveMessage(userId: string, text: string, model: string | null, now: Date) {
      const convo = await this.getOrCreateConversation(userId);
      return saveMessage(userId, {
        conversationId: convo.id,
        role: "assistant",
        source: "proactive",
        content: text,
        providerModel: model,
        createdAt: now,
      });
    },
  };
}

export type ChatService = ReturnType<typeof chatService>;
