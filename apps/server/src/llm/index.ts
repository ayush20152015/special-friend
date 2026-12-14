import type { Env } from "../lib/env.js";
import { GeminiProvider } from "./gemini.js";
import { MockProvider } from "./mock.js";
import { LlmError, type LlmProvider, type LlmRequest, type LlmResult } from "./types.js";

export * from "./types.js";

export function createProvider(env: Env, connector?: LlmProvider): LlmProvider {
  const base = baseProvider(env);
  return connector ? new PrimaryWithBackup(connector, base) : base;
}

/**
 * A primary provider (the Claude session connector) with a backup (Gemini or mock). Any failure of the primary
 * (offline, timeout, error) goes to the backup at once, so a missing laptop session never silences the bot.
 */
export class PrimaryWithBackup implements LlmProvider {
  readonly name: string;
  constructor(private primary: LlmProvider, private backup: LlmProvider) {
    this.name = primary.name;
  }

  async generate(req: LlmRequest): Promise<LlmResult> {
    try {
      return await this.primary.generate(req);
    } catch (err) {
      const kind = err instanceof LlmError ? err.kind : "provider_error";
      console.warn(`[llm] ${this.primary.name} unavailable (${kind}${err instanceof LlmError && err.detail ? `: ${err.detail}` : ""}); using ${this.backup.name}`);
      return this.backup.generate(req);
    }
  }
}

function baseProvider(env: Env): LlmProvider {
  if (env.LLM_PROVIDER === "gemini") {
    if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is required when LLM_PROVIDER=gemini");
    const models = [env.GEMINI_MODEL, ...env.GEMINI_FALLBACK_MODELS.split(",").map((m) => m.trim()).filter(Boolean)];
    const providers = [...new Set(models)].map(
      (model) => new GeminiProvider({ apiKey: env.GEMINI_API_KEY!, model, timeoutMs: env.LLM_TIMEOUT_MS }),
    );
    return providers.length === 1 ? providers[0]! : new FallbackProvider(providers);
  }
  return new MockProvider();
}

/**
 * Tries each provider in order, moving on when one is rate-limited or out of quota (429). Each Gemini
 * model has its own free-tier quota, so a lighter model keeps her talking when the main one runs out.
 * A provider that hit its limit is skipped for a cool-down so we don't spend a request on it every message.
 */
export class FallbackProvider implements LlmProvider {
  readonly name: string;
  private coolUntil = new Map<number, number>();
  constructor(private providers: LlmProvider[], private coolDownMs = 10 * 60_000, private now = () => Date.now()) {
    this.name = providers[0]!.name;
  }

  async generate(req: LlmRequest): Promise<LlmResult> {
    let lastErr: unknown;
    for (const [i, p] of this.providers.entries()) {
      if ((this.coolUntil.get(i) ?? 0) > this.now() && i < this.providers.length - 1) continue;
      try {
        return await p.generate(req);
      } catch (err) {
        lastErr = err;
        if (!(err instanceof LlmError && err.kind === "rate_limited")) throw err;
        this.coolUntil.set(i, this.now() + this.coolDownMs);
        console.warn(`[llm] provider #${i} rate-limited; trying next`);
      }
    }
    throw lastErr;
  }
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
