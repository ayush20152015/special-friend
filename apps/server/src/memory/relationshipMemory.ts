import type { PrismaClient } from "@prisma/client";
import { CHARACTER_ID } from "../character/profile.js";
import type { LlmProvider } from "../llm/types.js";

/**
 * RELATIONSHIP memory (brief §6): shared milestones and derived conversation summaries,
 * stored as relationship_events. Separate from user facts and from the character's lore.
 */
export type RelationshipEventType =
  | "first_chat"
  | "stage_up"
  | "stage_down"
  | "reset"
  | "paused"
  | "resumed"
  | "comfort_pause"
  | "lore_revealed"
  | "summary";

export const SUMMARY_EVERY = 30;

export function relationshipMemory(prisma: PrismaClient) {
  return {
    async record(userId: string, eventType: RelationshipEventType, eventSummary: string) {
      await prisma.relationshipEvent.create({
        data: { userId, characterId: CHARACTER_ID, eventType, eventSummary: eventSummary.slice(0, 1000) },
      });
    },

    /** Recent conversation summaries for the prompt, oldest first. */
    async recentSummaries(userId: string, limit = 3): Promise<string[]> {
      const rows = await prisma.relationshipEvent.findMany({
        where: { userId, characterId: CHARACTER_ID, eventType: "summary" },
        orderBy: { createdAt: "desc" },
        take: limit,
      });
      return rows.reverse().map((r) => r.eventSummary);
    },

    /**
     * Every SUMMARY_EVERY messages, condense the latest stretch of conversation into a short shared-history
     * note so older context survives without sending the whole history each turn. Best effort: failures are
     * logged and retried on a later turn.
     */
    async maybeSummarize(userId: string, conversationId: string, llm: LlmProvider): Promise<boolean> {
      const state = await prisma.relationshipState.findUnique({
        where: { userId_characterId: { userId, characterId: CHARACTER_ID } },
      });
      if (!state || state.messagesSinceSummary < SUMMARY_EVERY) return false;
      const rows = await prisma.message.findMany({
        where: { conversationId, role: { in: ["user", "assistant"] } },
        orderBy: { createdAt: "desc" },
        take: SUMMARY_EVERY,
      });
      const transcript = rows
        .reverse()
        .map((m) => `${m.role === "user" ? "User" : "Aanya"}: ${m.content}`)
        .join("\n")
        .slice(0, 12_000);
      try {
        const res = await llm.generate({
          system:
            "You summarise a chat between a user and Aanya, a fictional AI companion, for her shared-history notes. " +
            "Write 2-3 plain sentences in English, third person: topics discussed, plans, inside jokes, anything left unresolved. " +
            "Do not include passwords, numbers, addresses, health diagnoses or other sensitive details. Do not invent anything.",
          messages: [{ role: "user", content: transcript }],
          maxOutputTokens: 1024, // includes thinking tokens on Gemini 3
          temperature: 0.3,
        });
        const summary = res.text.trim().slice(0, 800);
        if (!summary) return false;
        await this.record(userId, "summary", summary);
        await prisma.relationshipState.update({
          where: { userId_characterId: { userId, characterId: CHARACTER_ID } },
          data: { messagesSinceSummary: 0 },
        });
        return true;
      } catch (err) {
        console.warn("[memory] summary failed:", (err as Error).name);
        return false;
      }
    },
  };
}

export type RelationshipMemory = ReturnType<typeof relationshipMemory>;
