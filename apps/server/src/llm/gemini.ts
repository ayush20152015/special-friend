import { LlmError, type LlmProvider, type LlmRequest, type LlmResult } from "./types.js";

interface GeminiOptions {
  apiKey: string;
  model: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Google Gemini via the REST generateContent endpoint. The API key stays on the server. */
export class GeminiProvider implements LlmProvider {
  readonly name = "gemini";
  private timeoutMs: number;
  private fetchImpl: typeof fetch;

  constructor(private opts: GeminiOptions) {
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async generate(req: LlmRequest): Promise<LlmResult> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.opts.model)}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: req.messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
      generationConfig: {
        temperature: req.temperature ?? 0.9,
        // Thinking models spend output tokens on hidden reasoning, so leave headroom; replies are capped later.
        maxOutputTokens: req.maxOutputTokens ?? 2048,
        ...thinkingConfigFor(this.opts.model),
      },
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: Response;
    let json: any;
    try {
      res = await this.fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": this.opts.apiKey },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      // Read the body inside the timeout too: a response that stalls half-way must not hang the reply.
      if (res.ok) {
        const raw = await res.text();
        try {
          json = JSON.parse(raw);
        } catch {
          throw new LlmError("malformed_response", "Provider returned invalid JSON");
        }
      }
    } catch (err) {
      if (err instanceof LlmError) throw err;
      // Not retried: a second slow attempt would only double the user's wait.
      if ((err as Error).name === "AbortError") throw new LlmError("timeout", "Provider timed out", false, `no response in ${this.timeoutMs}ms`);
      throw new LlmError("provider_error", "Could not reach provider", true, (err as Error).name);
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      const detail = await errorDetail(res);
      if (res.status === 429) throw new LlmError("rate_limited", "Provider rate limit reached", true, detail);
      if (res.status >= 500) throw new LlmError("provider_error", `Provider error ${res.status}`, true, detail);
      throw new LlmError("provider_error", `Provider rejected request (${res.status})`, false, detail);
    }

    if (json?.promptFeedback?.blockReason) throw new LlmError("blocked", "Provider blocked the prompt", false, String(json.promptFeedback.blockReason));
    const candidate = json?.candidates?.[0];
    // Skip hidden reasoning parts ("thought": true) that some models return.
    const parts = candidate?.content?.parts;
    const text = Array.isArray(parts) ? parts.filter((p: any) => !p?.thought).map((p: any) => (typeof p?.text === "string" ? p.text : "")).join("") : "";
    if (!text.trim()) {
      throw new LlmError("malformed_response", "Provider returned no text", false, `finishReason=${candidate?.finishReason ?? "none"}`);
    }
    return { text, model: json?.modelVersion ?? this.opts.model };
  }
}

/** Turn reasoning down for chat: faster, cheaper replies. Unknown models are left at their default. */
export function thinkingConfigFor(model: string): { thinkingConfig?: Record<string, unknown> } {
  if (/gemini-2\.5-flash/.test(model)) return { thinkingConfig: { thinkingBudget: 0 } };
  // Flash-Lite 3.x already defaults to minimal thinking; "low" would slow it down.
  if (/flash-lite/.test(model)) return {};
  // gemini-flash-latest is a Gemini 3+ Flash, whose default (medium) makes chat replies slow.
  if (/gemini-3|gemini-flash-latest/.test(model)) return { thinkingConfig: { thinkingLevel: "low" } };
  return {};
}

/** Google's error status and message (about the key/model/quota, never user content), shortened. */
async function errorDetail(res: Response): Promise<string> {
  try {
    const j: any = await res.json();
    const msg = typeof j?.error?.message === "string" ? j.error.message.replace(/\s+/g, " ").slice(0, 200) : "";
    return `${res.status} ${j?.error?.status ?? ""} ${msg}`.trim();
  } catch {
    return String(res.status);
  }
}
