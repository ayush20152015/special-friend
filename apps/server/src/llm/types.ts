export interface LlmMessage {
  role: "user" | "assistant";
  content: string;
}

export interface LlmRequest {
  system: string;
  messages: LlmMessage[];
  maxOutputTokens?: number;
  temperature?: number;
}

export interface LlmResult {
  text: string;
  model: string;
}

export interface LlmProvider {
  readonly name: string;
  generate(req: LlmRequest): Promise<LlmResult>;
}

export type LlmErrorKind = "timeout" | "rate_limited" | "provider_error" | "malformed_response" | "blocked";

export class LlmError extends Error {
  /** `detail`: provider status/reason for diagnosis. Never contains prompt or message content. */
  constructor(public kind: LlmErrorKind, message: string, public retryable = false, public detail?: string) {
    super(message);
    this.name = "LlmError";
  }
}
