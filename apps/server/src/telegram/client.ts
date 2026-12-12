/** The few Telegram Bot API calls we use. An interface so tests can use a fake. */
export interface TelegramApi {
  sendMessage(chatId: number, text: string): Promise<void>;
  sendTyping(chatId: number): Promise<void>;
  setWebhook(url: string, secretToken: string): Promise<void>;
}

/** Real client. The bot token is only ever in the request URL, never logged. */
export class TelegramClient implements TelegramApi {
  constructor(private token: string, private fetchImpl: typeof fetch = fetch) {}

  private async call(method: string, body: Record<string, unknown>): Promise<void> {
    const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const j: any = await res.json().catch(() => null);
      // Telegram's description is about the request (e.g. "chat not found"), not message content.
      throw new Error(`Telegram ${method} failed: ${res.status} ${j?.description ?? ""}`.trim());
    }
  }

  sendMessage(chatId: number, text: string) {
    return this.call("sendMessage", { chat_id: chatId, text });
  }

  sendTyping(chatId: number) {
    return this.call("sendChatAction", { chat_id: chatId, action: "typing" });
  }

  setWebhook(url: string, secretToken: string) {
    return this.call("setWebhook", {
      url,
      secret_token: secretToken,
      allowed_updates: ["message"],
      drop_pending_updates: false,
    });
  }
}
