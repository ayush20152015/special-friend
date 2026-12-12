import type { Env } from "../lib/env.js";
import { GeminiProvider } from "./gemini.js";
import { MockProvider } from "./mock.js";
import { LlmError, type LlmProvider, type LlmRequest, type LlmResult } from "./types.js";

export * from "./types.js";

export function createProvider(env: Env): LlmProvider {
  if (env.LLM_PROVIDER === "gemini") {
    if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is required when LLM_PROVIDER=gemini");
    return new GeminiProvider({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, timeoutMs: env.LLM_TIMEOUT_MS });
  }
  return new MockProvider();
}

/** One retry with a short backoff for retryable failures (timeouts, 429, 5xx). */
export async function generateWithRetry(provider: LlmProvider, req: LlmRequest, retries = 1, backoffMs = 800): Promise<LlmResult> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await provider.generate(req);
    } catch (err) {
      const retryable = err instanceof LlmError && err.retryable;
      if (!retryable || attempt >= retries) throw err;
      await new Promise((r) => setTimeout(r, backoffMs * (attempt + 1)));
    }
  }
}
