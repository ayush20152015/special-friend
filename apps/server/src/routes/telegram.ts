import { timingSafeEqual } from "node:crypto";
import { Router } from "express";
import type { TelegramBot, TelegramUpdate } from "../telegram/bot.js";

export const TELEGRAM_WEBHOOK_PATH = "/telegram/webhook";

function safeEqual(a: string | undefined, b: string) {
  if (!a) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Telegram calls this for every message. Only requests carrying our secret token
 * (X-Telegram-Bot-Api-Secret-Token, set via setWebhook) are accepted.
 */
export function telegramRouter(bot: TelegramBot, secret: string) {
  const r = Router();
  r.post(TELEGRAM_WEBHOOK_PATH, (req, res) => {
    if (!safeEqual(req.header("x-telegram-bot-api-secret-token"), secret)) {
      return res.status(401).json({ error: { code: "unauthorized", message: "Bad webhook secret" } });
    }
    const update = req.body as TelegramUpdate;
    if (typeof update?.update_id !== "number") return res.sendStatus(400);
    // Acknowledge at once so Telegram doesn't retry while the LLM is thinking.
    res.sendStatus(200);
    bot.handleUpdate(update).catch((err) => {
      console.error("[telegram] update failed:", err?.name ?? "Error", err?.message);
    });
  });
  return r;
}
