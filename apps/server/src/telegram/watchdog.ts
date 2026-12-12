import type { TelegramApi } from "./client.js";

/**
 * Keeps the Telegram webhook healthy and visible. Every check asks Telegram for the webhook's state and
 * re-registers it when it points somewhere else, is missing, or Telegram reports recent delivery errors
 * with messages waiting. The status (no secrets, no message content) is shown on /health.
 */
export interface TelegramStatus {
  webhook: "ok" | "repaired" | "wrong_url" | "delivery_errors" | "unreachable" | "unknown";
  pendingUpdates: number | null;
  lastError: string | null;
  lastErrorAt: string | null;
  checkedAt: string | null;
  repairs: number;
  /** Why the last check itself failed (e.g. "401 Unauthorized" = bad bot token). Never contains the token. */
  checkError: string | null;
}

/** Telegram errors older than this are history, not a current problem. */
const RECENT_ERROR_MS = 15 * 60_000;

export function telegramWatchdog(opts: { api: TelegramApi; expectedUrl: string; secret: string; clock?: () => Date }) {
  const clock = opts.clock ?? (() => new Date());
  const state: TelegramStatus = { webhook: "unknown", pendingUpdates: null, lastError: null, lastErrorAt: null, checkedAt: null, repairs: 0, checkError: null };

  async function register(reason: string) {
    await opts.api.setWebhook(opts.expectedUrl, opts.secret);
    state.repairs++;
    console.warn(`[telegram] webhook re-registered (${reason})`);
  }

  async function check(): Promise<TelegramStatus> {
    const now = clock();
    try {
      const info = await opts.api.getWebhookInfo();
      state.checkError = null;
      state.pendingUpdates = info.pending_update_count ?? 0;
      state.lastError = info.last_error_message ?? null;
      state.lastErrorAt = info.last_error_date ? new Date(info.last_error_date * 1000).toISOString() : null;
      const recentError = !!info.last_error_date && now.getTime() - info.last_error_date * 1000 < RECENT_ERROR_MS;

      if (info.url !== opts.expectedUrl) {
        console.warn(`[telegram] webhook url mismatch (registered=${info.url ? "other" : "none"})`);
        await register("url mismatch");
        state.webhook = "repaired";
      } else if (recentError && state.pendingUpdates > 0) {
        console.warn(`[telegram] delivery errors: pending=${state.pendingUpdates} last="${state.lastError}"`);
        await register("recent delivery errors");
        state.webhook = "delivery_errors";
      } else {
        state.webhook = "ok";
      }
    } catch (err) {
      state.webhook = "unreachable";
      const e = err as Error & { status?: number; description?: string; cause?: { code?: string } };
      state.checkError =
        e.status !== undefined ? `${e.status} ${e.description ?? ""}`.trim() : `${e.message}${e.cause?.code ? ` (${e.cause.code})` : ""}`;
      console.error("[telegram] webhook check failed:", (err as Error).message);
    }
    state.checkedAt = now.toISOString();
    return { ...state };
  }

  return {
    check,
    status: (): TelegramStatus => ({ ...state }),
    /** First check right away, then every intervalMs. Returns a stop function. */
    start(intervalMs: number) {
      void check();
      const t = setInterval(() => void check(), intervalMs);
      t.unref?.();
      return () => clearInterval(t);
    },
  };
}
