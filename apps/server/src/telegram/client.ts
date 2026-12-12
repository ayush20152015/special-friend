/** The Telegram Bot API calls we use. An interface so tests can use a fake. */
export interface TelegramApi {
  sendMessage(chatId: number | string, text: string): Promise<void>;
  sendTyping(chatId: number | string): Promise<void>;
  setWebhook(url: string, secretToken: string): Promise<void>;
  setMyCommands(commands: Array<{ command: string; description: string }>): Promise<void>;
  getWebhookInfo(): Promise<WebhookInfo>;
}

/** The parts of Telegram's getWebhookInfo we use. Contains no message content. */
export interface WebhookInfo {
  url: string;
  pending_update_count: number;
  last_error_date?: number;
  last_error_message?: string;
}

export class TelegramApiError extends Error {
  constructor(public method: string, public status: number, public description: string) {
    super(`Telegram ${method} failed: ${status} ${description}`.trim());
    this.name = "TelegramApiError";
  }
}

/** Real client. The bot token is only ever in the request URL, never logged. */
export class TelegramClient implements TelegramApi {
  constructor(private token: string, private fetchImpl: typeof fetch = fetch, private retryDelayMs = 1000) {}

  /** Network errors (timeouts, resets) are retried up to 3 attempts; Telegram's own HTTP errors are not. */
  private async call<T = unknown>(method: string, body: Record<string, unknown>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.once<T>(method, body);
      } catch (err) {
        if (err instanceof TelegramApiError || attempt >= 3) throw err;
        console.warn(`[telegram] ${method} network error (attempt ${attempt}): ${(err as Error).message}`);
        await new Promise((r) => setTimeout(r, this.retryDelayMs * attempt));
      }
    }
  }

  private async once<T>(method: string, body: Record<string, unknown>): Promise<T> {
    const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const j: any = await res.json().catch(() => null);
      // Telegram's description is about the request (e.g. "bot was blocked by the user"), not message content.
      throw new TelegramApiError(method, res.status, String(j?.description ?? ""));
    }
    const j: any = await res.json().catch(() => null);
    return j?.result as T;
  }

  sendMessage(chatId: number | string, text: string) {
    return this.call<void>("sendMessage", { chat_id: chatId, text });
  }

  sendTyping(chatId: number | string) {
    return this.call<void>("sendChatAction", { chat_id: chatId, action: "typing" });
  }

  setWebhook(url: string, secretToken: string) {
    return this.call<void>("setWebhook", { url, secret_token: secretToken, allowed_updates: ["message"] });
  }

  getWebhookInfo() {
    return this.call<WebhookInfo>("getWebhookInfo", {});
  }

  setMyCommands(commands: Array<{ command: string; description: string }>) {
    return this.call<void>("setMyCommands", { commands });
  }
}

/** Telegram returns 403 when the user blocked the bot or deleted their account. */
export const isTelegramUnreachable = (err: unknown) =>
  err instanceof TelegramApiError && (err.status === 403 || /chat not found|user is deactivated/i.test(err.description));
