import type { PrismaClient, UserMemory } from "@prisma/client";
import { MEMORY_MAX_LENGTH, type MemoryItem, type MemoryRevision } from "@sf/shared";
import { contentTokens } from "../embeddings/mock.js";
import { vectorStore } from "../embeddings/store.js";
import type { EmbeddingProvider } from "../embeddings/types.js";
import { HttpError } from "../lib/errors.js";

/**
 * USER memory (brief §6, §11): facts about the user, kept apart from the character's fictional lore
 * and from relationship events. A memory exists only because the user stated it ("remember that…",
 * /remember, Settings) or confirmed a suggestion. Each one carries provenance (source, confidence,
 * last confirmed) and corrections keep an audit trail.
 */

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(password|passcode|pin|otp|cvv|pwd)\b/i, "passwords, PINs or OTPs"],
  [/\b(aadhaar|aadhar|pan card|passport|ssn)\b/i, "ID numbers"],
  [/\d[\d\s-]{8,}\d/, "long numbers (card, account or ID numbers)"],
];

/** Returns why a memory must not be stored, or null if it's fine. */
export function memoryRejection(text: string): string | null {
  for (const [re, what] of SECRET_PATTERNS) if (re.test(text)) return `I don't store ${what}, for your safety.`;
  return null;
}

/** Detects an explicit request like "remember that…" / "yaad rakhna ki…" in a chat message. */
export function explicitRememberRequest(text: string): string | null {
  const m = text
    .trim()
    .match(/^(?:please\s+|plz\s+)?(?:remember|yaad\s+rakh(?:na|o|iyo|lo)?|note\s+kar\s*(?:lo|o|na)?|don'?t\s+forget)(?:\s+(?:that|ki|ke))?\s*[:,-]?\s+(.{2,})$/i);
  return m ? m[1]!.trim().replace(/[.!]+$/, "") : null;
}

/** Memories are data that end up in prompts: one line, no markdown headings, bounded length. */
export function cleanMemoryText(text: string): string {
  return text
    .replace(/[\r\n\t]+/g, " ")
    .replace(/#+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MEMORY_MAX_LENGTH);
}

export const normalizeMemoryText = (t: string) => cleanMemoryText(t).toLowerCase();

export const toMemoryItem = (m: UserMemory): MemoryItem => ({
  id: m.id,
  text: m.memoryText,
  category: m.category,
  source: m.source,
  version: m.version,
  lastConfirmedAt: m.lastConfirmedAt?.toISOString() ?? null,
  createdAt: m.createdAt.toISOString(),
  updatedAt: m.updatedAt.toISOString(),
});

export interface RetrievedMemory {
  id: string;
  text: string;
  source: string;
  createdAt: Date;
  lastConfirmedAt: Date | null;
  version: number;
  score: number;
  via: "vector" | "keyword" | "both";
}

const MAX_MEMORIES_PER_USER = 100;
export const MAX_RETRIEVED_MEMORIES = 5;

/** Fraction of the memory's content words that appear in the query (0..1). */
export function keywordScore(memory: string, queryTokens: Set<string>): number {
  const words = [...new Set(contentTokens(memory))];
  if (!words.length) return 0;
  const hits = words.filter((w) => queryTokens.has(w)).length;
  return hits / Math.min(words.length, 4);
}

export function userMemoryService(prisma: PrismaClient, embedder: EmbeddingProvider | null = null) {
  const vectors = vectorStore(prisma);

  async function owned(userId: string, id: string) {
    const m = await prisma.userMemory.findFirst({ where: { id, userId } });
    if (!m) throw new HttpError(404, "memory_not_found", "Memory not found");
    return m;
  }

  function validate(text: string) {
    const t = cleanMemoryText(text);
    if (t.length < 2) throw new HttpError(400, "memory_rejected", "That memory is empty.");
    const why = memoryRejection(t);
    if (why) throw new HttpError(400, "memory_rejected", why);
    return t;
  }

  /** Best effort: a failure leaves the vector empty; keyword retrieval still works and backfill retries. */
  async function embed(id: string, text: string) {
    if (!embedder) return;
    try {
      const [v] = await embedder.embed([text], "document");
      if (v) await vectors.setMemoryEmbedding(id, v, embedder.model);
    } catch (err) {
      console.warn("[memory] embedding failed:", (err as Error).message);
    }
  }

  return {
    async list(userId: string): Promise<MemoryItem[]> {
      const rows = await prisma.userMemory.findMany({
        where: { userId, consentStatus: "confirmed" },
        orderBy: { createdAt: "asc" },
      });
      return rows.map(toMemoryItem);
    },

    /** Stores a memory the user explicitly provided (consent is the act of asking). */
    async add(userId: string, text: string, source: string = "chat", category = "explicit"): Promise<MemoryItem> {
      const memoryText = validate(text);
      const count = await prisma.userMemory.count({ where: { userId } });
      if (count >= MAX_MEMORIES_PER_USER) throw new HttpError(400, "memory_limit", "You've reached the memory limit. Delete some first.");
      const dup = await prisma.userMemory.findFirst({ where: { userId, memoryText: { equals: memoryText, mode: "insensitive" } } });
      if (dup) {
        const refreshed = await prisma.userMemory.update({ where: { id: dup.id }, data: { lastConfirmedAt: new Date() } });
        return toMemoryItem(refreshed);
      }
      const row = await prisma.userMemory.create({
        data: { userId, memoryText, category, source, importance: 2, confidence: 1, consentStatus: "confirmed", lastConfirmedAt: new Date() },
      });
      await embed(row.id, memoryText);
      return toMemoryItem(row);
    },

    /**
     * Correction (brief §12-C): the new text wins at once. The old text is kept in the revision log and
     * its vector is dropped in the same transaction, so the old wording can never be retrieved again.
     */
    async update(userId: string, id: string, text: string, reason = "correction"): Promise<MemoryItem> {
      const before = await owned(userId, id);
      const memoryText = validate(text);
      if (memoryText === before.memoryText) return toMemoryItem(before);
      const row = await prisma.$transaction(async (tx) => {
        await tx.userMemoryRevision.create({
          data: { memoryId: id, userId, version: before.version, previousText: before.memoryText, newText: memoryText, reason },
        });
        await tx.$executeRaw`UPDATE user_memories SET embedding = NULL, embedding_model = NULL WHERE id = ${id}`;
        return tx.userMemory.update({
          where: { id },
          data: { memoryText, version: { increment: 1 }, lastConfirmedAt: new Date(), confidence: 1 },
        });
      });
      await embed(id, memoryText);
      return toMemoryItem(row);
    },

    async revisions(userId: string, id: string): Promise<MemoryRevision[]> {
      await owned(userId, id);
      const rows = await prisma.userMemoryRevision.findMany({ where: { memoryId: id, userId }, orderBy: { version: "asc" } });
      return rows.map((r) => ({
        version: r.version,
        previousText: r.previousText,
        newText: r.newText,
        reason: r.reason,
        createdAt: r.createdAt.toISOString(),
      }));
    },

    /** Deletes the memory, its vector and its revision history. */
    async remove(userId: string, id: string): Promise<void> {
      await owned(userId, id);
      await prisma.userMemory.delete({ where: { id } });
    },

    async clear(userId: string): Promise<number> {
      return (await prisma.userMemory.deleteMany({ where: { userId } })).count;
    },

    /**
     * Retrieval for the prompt (brief §11): a small set of memories relevant to the query, by keyword
     * overlap and/or vector similarity. Unrelated memories are not returned; an empty result is fine.
     */
    async relevant(userId: string, query: string, queryVector: number[] | null = null, limit = MAX_RETRIEVED_MEMORIES): Promise<RetrievedMemory[]> {
      if (!query.trim()) return [];
      const rows = await prisma.userMemory.findMany({
        where: { userId, consentStatus: "confirmed" },
        take: MAX_MEMORIES_PER_USER,
      });
      if (!rows.length) return [];

      const scores = new Map<string, { score: number; via: RetrievedMemory["via"] }>();
      const qTokens = new Set(contentTokens(query));
      for (const r of rows) {
        const k = keywordScore(r.memoryText, qTokens);
        if (k >= 0.25) scores.set(r.id, { score: Math.min(1, k), via: "keyword" });
      }
      if (embedder && queryVector) {
        try {
          const hits = await vectors.searchMemories(userId, queryVector, embedder.model, limit * 2);
          for (const h of hits) {
            if (h.similarity < embedder.minSimilarity.memory) continue;
            const prev = scores.get(h.id);
            scores.set(h.id, prev ? { score: Math.max(prev.score, h.similarity), via: "both" } : { score: h.similarity, via: "vector" });
          }
        } catch (err) {
          console.warn("[memory] vector search failed:", (err as Error).message);
        }
      }
      const byId = new Map(rows.map((r) => [r.id, r]));
      return [...scores.entries()]
        .filter(([id]) => byId.has(id))
        .sort((a, b) => b[1].score - a[1].score)
        .slice(0, limit)
        .map(([id, s]) => {
          const r = byId.get(id)!;
          return {
            id,
            text: r.memoryText,
            source: r.source,
            createdAt: r.createdAt,
            lastConfirmedAt: r.lastConfirmedAt,
            version: r.version,
            score: s.score,
            via: s.via,
          };
        });
    },

    embedder,
  };
}

export type UserMemoryService = ReturnType<typeof userMemoryService>;
