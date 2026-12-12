import { hashString } from "../lib/time.js";
import { EMBEDDING_DIMS, l2normalize, type EmbeddingKind, type EmbeddingProvider } from "./types.js";

/** Words that carry no topic (English + Hinglish). */
export const STOPWORDS = new Set(
  (
    "a an the is am are was were be been to of in on at for and or but with my your me you i we it this that " +
    "do does did have has had not no so if then than just very really about from by as what when where how why " +
    "hai hain ho hoon tha thi the ka ki ke ko se me mein main mai tum tu aap ye yeh wo woh kya kaise kab kahan " +
    "aur ya na nahi bhi toh to hi ek kuch bahut yaar ji haan"
  ).split(/\s+/),
);

export function contentTokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9ऀ-ॿ]+/g) ?? [])
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map((t) => (t.length > 3 && t.endsWith("s") ? t.slice(0, -1) : t));
}

/**
 * Deterministic offline embedding: hashed bag of content words. Similar only when words overlap, so
 * tests are predictable. Used when LLM_PROVIDER=mock and in tests.
 */
export class MockEmbeddingProvider implements EmbeddingProvider {
  readonly model = "mock-hash-v1";
  readonly minSimilarity = { memory: 0.25, lore: 0.35 };

  async embed(texts: string[], _kind?: EmbeddingKind): Promise<number[][]> {
    return texts.map((t) => {
      const v = new Array<number>(EMBEDDING_DIMS).fill(0);
      for (const tok of contentTokens(t)) {
        const h = hashString(tok);
        v[h % EMBEDDING_DIMS]! += h & 1 ? 1 : -1;
      }
      return l2normalize(v);
    });
  }
}
