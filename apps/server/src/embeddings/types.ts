/**
 * Embeddings for semantic retrieval (brief §11, Phase 2). Vectors are stored in pgvector columns of
 * EMBEDDING_DIMS and only compared with vectors produced by the same `model` id.
 */
export const EMBEDDING_DIMS = 768;

export type EmbeddingKind = "document" | "query";

export interface EmbeddingProvider {
  /** Stored in embedding_model; vectors from different models are never compared. */
  readonly model: string;
  /** Cosine-similarity cut-offs. They depend on the model, so each provider has its own defaults. */
  readonly minSimilarity: { memory: number; lore: number };
  embed(texts: string[], kind: EmbeddingKind): Promise<number[][]>;
}

export function l2normalize(v: number[]): number[] {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return n === 0 ? v : v.map((x) => x / n);
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
