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
      generationConfig: { temperature: req.temperature ?? 0.9, maxOutputTokens: req.maxOutputTokens ?? 400 },
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": this.opts.apiKey },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      if ((err as Error).name === "AbortError") throw new LlmError("timeout", "Provider timed out", true);
      throw new LlmError("provider_error", "Could not reach provider", true);
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 429) throw new LlmError("rate_limited", "Provider rate limit reached", true);
    if (res.status >= 500) throw new LlmError("provider_error", `Provider error ${res.status}`, true);
    if (!res.ok) throw new LlmError("provider_error", `Provider rejected request (${res.status})`, false);

    let json: any;
    try {
      json = await res.json();
    } catch {
      throw new LlmError("malformed_response", "Provider returned invalid JSON");
    }
    if (json?.promptFeedback?.blockReason) throw new LlmError("blocked", "Provider blocked the prompt");
    const parts = json?.candidates?.[0]?.content?.parts;
    const text = Array.isArray(parts) ? parts.map((p: any) => (typeof p?.text === "string" ? p.text : "")).join("") : "";
    if (!text.trim()) throw new LlmError("malformed_response", "Provider returned no text");
    return { text, model: json?.modelVersion ?? this.opts.model };
  }
}
