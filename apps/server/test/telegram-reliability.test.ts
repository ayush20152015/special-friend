import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { startKeepAwake } from "../src/lib/keepAwake.js";
import type { TelegramApi, WebhookInfo } from "../src/telegram/client.js";
import { telegramWatchdog } from "../src/telegram/watchdog.js";

const URL_OK = "https://api.example.com/telegram/webhook";
const now = new Date("2026-12-12T14:00:00Z");

function fakeApi(info: WebhookInfo | Error) {
  const calls: string[] = [];
  const api: TelegramApi = {
    sendMessage: async () => {},
    sendTyping: async () => {},
    setMyCommands: async () => {},
    setWebhook: async (url) => void calls.push(url),
    getWebhookInfo: async () => {
      if (info instanceof Error) throw info;
      return info;
    },
  };
  return { api, calls };
}

const dog = (info: WebhookInfo | Error) => {
  const f = fakeApi(info);
  return { ...f, w: telegramWatchdog({ api: f.api, expectedUrl: URL_OK, secret: "s".repeat(32), clock: () => now }) };
};
const secondsAgo = (s: number) => Math.floor(now.getTime() / 1000) - s;

describe("telegram webhook watchdog", () => {
  it("reports ok when the webhook is ours and healthy", async () => {
    const { w, calls } = dog({ url: URL_OK, pending_update_count: 0 });
    expect(await w.check()).toMatchObject({ webhook: "ok", pendingUpdates: 0, repairs: 0 });
    expect(calls).toEqual([]);
  });

  it("re-registers a missing or foreign webhook", async () => {
    for (const url of ["", "https://somewhere-else.example/hook"]) {
      const { w, calls } = dog({ url, pending_update_count: 3 });
      expect(await w.check()).toMatchObject({ webhook: "repaired", repairs: 1 });
      expect(calls).toEqual([URL_OK]);
    }
  });

  it("re-registers when Telegram reports recent delivery errors with messages waiting", async () => {
    const { w, calls } = dog({ url: URL_OK, pending_update_count: 4, last_error_date: secondsAgo(120), last_error_message: "Wrong response from the webhook: 502 Bad Gateway" });
    const s = await w.check();
    expect(s).toMatchObject({ webhook: "delivery_errors", pendingUpdates: 4, lastError: "Wrong response from the webhook: 502 Bad Gateway" });
    expect(calls).toEqual([URL_OK]);
  });

  it("treats old errors as history", async () => {
    const { w, calls } = dog({ url: URL_OK, pending_update_count: 0, last_error_date: secondsAgo(3 * 3600), last_error_message: "Connection timed out" });
    expect(await w.check()).toMatchObject({ webhook: "ok", lastError: "Connection timed out" });
    expect(calls).toEqual([]);
  });

  it("reports unreachable when Telegram can't be asked", async () => {
    const { w } = dog(new Error("fetch failed"));
    expect(await w.check()).toMatchObject({ webhook: "unreachable", checkError: "fetch failed" });
    const { TelegramApiError } = await import("../src/telegram/client.js");
    const { w: w2 } = dog(new TelegramApiError("getWebhookInfo", 401, "Unauthorized"));
    expect(await w2.check()).toMatchObject({ webhook: "unreachable", checkError: "401 Unauthorized" });
  });

  it("shows the status on /health without secrets", async () => {
    const { w } = dog({ url: URL_OK, pending_update_count: 2, last_error_date: secondsAgo(60), last_error_message: "Read timeout expired" });
    await w.check();
    const app = createApp({ checkDb: async () => true, telegramStatus: w.status });
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.telegram).toMatchObject({ webhook: "delivery_errors", pendingUpdates: 2, lastError: "Read timeout expired" });
    expect(JSON.stringify(res.body)).not.toContain("s".repeat(32));
  });
});

describe("keep-awake", () => {
  afterEach(() => vi.useRealTimers());

  it("pings the public /health on every interval and survives failures", async () => {
    vi.useFakeTimers();
    const urls: string[] = [];
    let fail = true;
    const fetchImpl = (async (u: string) => {
      urls.push(String(u));
      if (fail) throw new Error("down");
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const stop = startKeepAwake("https://api.example.com/", 600_000, fetchImpl);
    await vi.advanceTimersByTimeAsync(600_000);
    fail = false;
    await vi.advanceTimersByTimeAsync(600_000);
    stop();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(urls).toEqual(["https://api.example.com/health", "https://api.example.com/health"]);
  });
});

describe("telegram client retries", () => {
  it("retries network errors but not Telegram HTTP errors", async () => {
    const { TelegramClient, TelegramApiError } = await import("../src/telegram/client.js");
    let n = 0;
    const flaky = (async () => {
      if (++n < 3) throw new Error("fetch failed");
      return new Response(JSON.stringify({ ok: true, result: { url: "u", pending_update_count: 0 } }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await new TelegramClient("t".repeat(30), flaky, 0).getWebhookInfo()).toMatchObject({ url: "u" });
    expect(n).toBe(3);
    let m = 0;
    const forbidden = (async () => (m++, new Response(JSON.stringify({ description: "Forbidden" }), { status: 403 }))) as unknown as typeof fetch;
    await expect(new TelegramClient("t".repeat(30), forbidden, 0).sendMessage(1, "x")).rejects.toBeInstanceOf(TelegramApiError);
    expect(m).toBe(1);
  });
});
