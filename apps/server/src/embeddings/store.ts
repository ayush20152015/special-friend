import type { PrismaClient } from "@prisma/client";
import { EMBEDDING_DIMS, type EmbeddingProvider } from "./types.js";

/**
 * pgvector reads/writes. Prisma can't express vector columns, so these use parameterised raw SQL.
 * Every query is scoped by user id where user data is involved.
 */
export const toVectorLiteral = (v: number[]) => {
  if (v.length !== EMBEDDING_DIMS || v.some((x) => !Number.isFinite(x))) throw new Error("invalid embedding");
  return `[${v.join(",")}]`;
};

export interface ScoredId {
  id: string;
  similarity: number;
}

export function vectorStore(prisma: PrismaClient) {
  return {
    async setMemoryEmbedding(id: string, v: number[], model: string) {
      await prisma.$executeRaw`UPDATE user_memories SET embedding = ${toVectorLiteral(v)}::vector, embedding_model = ${model} WHERE id = ${id}`;
    },

    async setLoreEmbedding(id: string, v: number[], model: string) {
      await prisma.$executeRaw`UPDATE character_lore SET embedding = ${toVectorLiteral(v)}::vector, embedding_model = ${model} WHERE id = ${id}`;
    },

    async clearMemoryEmbedding(id: string) {
      await prisma.$executeRaw`UPDATE user_memories SET embedding = NULL, embedding_model = NULL WHERE id = ${id}`;
    },

    /** Confirmed memories of this user only, nearest first. */
    async searchMemories(userId: string, query: number[], model: string, limit: number): Promise<ScoredId[]> {
      const rows = await prisma.$queryRaw<Array<{ id: string; similarity: number }>>`
        SELECT id, 1 - (embedding <=> ${toVectorLiteral(query)}::vector) AS similarity
        FROM user_memories
        WHERE user_id = ${userId} AND consent_status = 'confirmed'
          AND embedding IS NOT NULL AND embedding_model = ${model}
        ORDER BY embedding <=> ${toVectorLiteral(query)}::vector
        LIMIT ${limit}`;
      return rows.map((r) => ({ id: r.id, similarity: Number(r.similarity) }));
    },

    async searchLore(characterId: string, query: number[], model: string, limit: number): Promise<ScoredId[]> {
      const rows = await prisma.$queryRaw<Array<{ id: string; similarity: number }>>`
        SELECT id, 1 - (embedding <=> ${toVectorLiteral(query)}::vector) AS similarity
        FROM character_lore
        WHERE character_id = ${characterId} AND active AND embedding IS NOT NULL AND embedding_model = ${model}
        ORDER BY embedding <=> ${toVectorLiteral(query)}::vector
        LIMIT ${limit}`;
      return rows.map((r) => ({ id: r.id, similarity: Number(r.similarity) }));
    },

    /**
     * Embeds lore and memories that have no vector or one from another model. Best effort and batched;
     * safe to run repeatedly (e.g. on every boot or after switching embedding models).
     */
    async backfill(embedder: EmbeddingProvider, batchSize = 50): Promise<{ lore: number; memories: number }> {
      const done = { lore: 0, memories: 0 };
      for (;;) {
        const lore = await prisma.$queryRaw<Array<{ id: string; lore_text: string }>>`
          SELECT id, lore_text FROM character_lore
          WHERE embedding IS NULL OR embedding_model IS DISTINCT FROM ${embedder.model} LIMIT ${batchSize}`;
        if (!lore.length) break;
        const vecs = await embedder.embed(lore.map((l) => l.lore_text), "document");
        for (let i = 0; i < lore.length; i++) await this.setLoreEmbedding(lore[i]!.id, vecs[i]!, embedder.model);
        done.lore += lore.length;
      }
      for (;;) {
        const mems = await prisma.$queryRaw<Array<{ id: string; memory_text: string }>>`
          SELECT id, memory_text FROM user_memories
          WHERE embedding IS NULL OR embedding_model IS DISTINCT FROM ${embedder.model} LIMIT ${batchSize}`;
        if (!mems.length) break;
        const vecs = await embedder.embed(mems.map((m) => m.memory_text), "document");
        for (let i = 0; i < mems.length; i++) await this.setMemoryEmbedding(mems[i]!.id, vecs[i]!, embedder.model);
        done.memories += mems.length;
      }
      return done;
    },
  };
}

export type VectorStore = ReturnType<typeof vectorStore>;
