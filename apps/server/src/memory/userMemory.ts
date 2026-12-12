import type { PrismaClient, UserMemory } from "@prisma/client";
import { MEMORY_MAX_LENGTH, type MemoryItem } from "@sf/shared";
import { HttpError } from "../lib/errors.js";
import { tokenize } from "../lib/time.js";

/**
 * USER memory (brief §6): facts the user explicitly asked to be remembered. Never inferred.
 * Kept strictly apart from the character's fictional lore and from relationship events.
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

export const toMemoryItem = (m: UserMemory): MemoryItem => ({
  id: m.id,
  text: m.memoryText,
  category: m.category,
  createdAt: m.createdAt.toISOString(),
  updatedAt: m.updatedAt.toISOString(),
});

const MAX_MEMORIES_PER_USER = 100;

export function userMemoryService(prisma: PrismaClient) {
  async function owned(userId: string, id: string) {
    const m = await prisma.userMemory.findFirst({ where: { id, userId } });
    if (!m) throw new HttpError(404, "memory_not_found", "Memory not found");
    return m;
  }

  function validate(text: string) {
    const t = text.trim().slice(0, MEMORY_MAX_LENGTH);
    const why = memoryRejection(t);
    if (why) throw new HttpError(400, "memory_rejected", why);
    return t;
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
    async add(userId: string, text: string, category = "explicit"): Promise<MemoryItem> {
      const memoryText = validate(text);
      const count = await prisma.userMemory.count({ where: { userId } });
      if (count >= MAX_MEMORIES_PER_USER) throw new HttpError(400, "memory_limit", "You've reached the memory limit. Delete some first.");
      const dup = await prisma.userMemory.findFirst({ where: { userId, memoryText: { equals: memoryText, mode: "insensitive" } } });
      if (dup) return toMemoryItem(dup);
      const row = await prisma.userMemory.create({
        data: { userId, memoryText, category, importance: 2, consentStatus: "confirmed" },
      });
      return toMemoryItem(row);
    },

    async update(userId: string, id: string, text: string): Promise<MemoryItem> {
      await owned(userId, id);
      const row = await prisma.userMemory.update({ where: { id }, data: { memoryText: validate(text) } });
      return toMemoryItem(row);
    },

    async remove(userId: string, id: string): Promise<void> {
      await owned(userId, id);
      await prisma.userMemory.delete({ where: { id } });
    },

    async clear(userId: string): Promise<number> {
      return (await prisma.userMemory.deleteMany({ where: { userId } })).count;
    },

    /**
     * Retrieval for the prompt: memories sharing words with the current message first, then the most
     * recent. No vector search yet (brief: add pgvector only when needed).
     */
    async relevant(userId: string, message: string, limit = 8): Promise<string[]> {
      const rows = await prisma.userMemory.findMany({
        where: { userId, consentStatus: "confirmed" },
        orderBy: { updatedAt: "desc" },
        take: MAX_MEMORIES_PER_USER,
      });
      const words = tokenize(message);
      const scored = rows.map((r, i) => {
        let overlap = 0;
        for (const w of tokenize(r.memoryText)) if (w.length > 2 && words.has(w)) overlap++;
        return { text: r.memoryText, score: overlap * 10 + r.importance - i * 0.01 };
      });
      return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.text);
    },
  };
}

export type UserMemoryService = ReturnType<typeof userMemoryService>;
