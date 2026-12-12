import { EMBEDDING_DIMS, l2normalize, type EmbeddingKind, type EmbeddingProvider } from "./types.js";

/**
 * Gemini embeddings (batchEmbedContents) truncated to EMBEDDING_DIMS. Google recommends normalizing
 * vectors below the full size, so they are L2-normalized here. The key stays server-side.
 */
export class GeminiEmbeddingProvider implements EmbeddingProvider {
  readonly model: string;
  readonly minSimilarity: { memory: number; lore: number };

  constructor(
    private opts: {
      apiKey: string;
      model: string;
      timeoutMs?: number;
      fetchImpl?: typeof fetch;
      minSimilarity?: { memory: number; lore: number };
    },
  ) {
    this.model = `gemini:${opts.model}:${EMBEDDING_DIMS}`;
    // Starting points; tune with `npm run eval` on real conversations.
    this.minSimilarity = opts.minSimilarity ?? { memory: 0.6, lore: 0.65 };
  }

  async embed(texts: string[], kind: EmbeddingKind): Promise<number[][]> {
    if (!texts.length) return [];
    const model = `models/${this.opts.model}`;
    const res = await (this.opts.fetchImpl ?? fetch)(
      `https://generativelanguage.googleapis.com/v1beta/${model}:batchEmbedContents`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": this.opts.apiKey },
        body: JSON.stringify({
          requests: texts.map((text) => ({
            model,
            content: { parts: [{ text }] },
            taskType: kind === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT",
            outputDimensionality: EMBEDDING_DIMS,
          })),
        }),
        // Short: a query embedding sits in front of every reply, and retrieval falls back to keywords on failure.
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 4_000),
      },
    );
    if (!res.ok) throw new Error(`embedding request failed: ${res.status}`);
    const json: any = await res.json();
    const out: number[][] = (json?.embeddings ?? []).map((e: any) => e?.values);
    if (out.length !== texts.length || out.some((v) => !Array.isArray(v) || v.length !== EMBEDDING_DIMS)) {
      throw new Error("embedding response malformed");
    }
    return out.map(l2normalize);
  }
}
