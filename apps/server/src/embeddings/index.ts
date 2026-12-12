import type { Env } from "../lib/env.js";
import { GeminiEmbeddingProvider } from "./gemini.js";
import { MockEmbeddingProvider } from "./mock.js";
import type { EmbeddingProvider } from "./types.js";

export * from "./types.js";

/** null = semantic search off (keyword retrieval only). */
export function createEmbeddingProvider(env: Env): EmbeddingProvider | null {
  const choice = env.EMBEDDING_PROVIDER ?? (env.LLM_PROVIDER === "gemini" ? "gemini" : "mock");
  const min =
    env.MEMORY_MIN_SIMILARITY !== undefined || env.LORE_MIN_SIMILARITY !== undefined
      ? { memory: env.MEMORY_MIN_SIMILARITY ?? 0.6, lore: env.LORE_MIN_SIMILARITY ?? 0.65 }
      : undefined;
  if (choice === "off") return null;
  if (choice === "gemini") {
    if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is required for EMBEDDING_PROVIDER=gemini");
    return new GeminiEmbeddingProvider({ apiKey: env.GEMINI_API_KEY, model: env.EMBEDDING_MODEL, minSimilarity: min });
  }
  return new MockEmbeddingProvider();
}
