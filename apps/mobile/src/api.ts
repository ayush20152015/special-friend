import {
  APP_KEY_HEADER,
  DEV_USER_HEADER,
  type ApiError,
  type ConversationResponse,
  type HealthResponse,
  type MessagesResponse,
  type RetryResponse,
  type SendMessageResponse,
} from "@sf/shared";

export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:4000";
// Dev-only identity. Real auth replaces this later; it is the only place the app sets who the user is.
const DEV_USER = process.env.EXPO_PUBLIC_DEV_USER ?? "dev-user";
// Shared key for the deployed server. EXPO_PUBLIC_ values are bundled into the app, so this only
// keeps out casual strangers; it is not real security.
const APP_KEY = process.env.EXPO_PUBLIC_APP_KEY;

export class ApiRequestError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}, timeoutMs = 45_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        [DEV_USER_HEADER]: DEV_USER,
        ...(APP_KEY ? { [APP_KEY_HEADER]: APP_KEY } : {}),
        ...init.headers,
      },
      signal: controller.signal,
    });
  } catch (e) {
    throw new ApiRequestError(0, "network_error", (e as Error).name === "AbortError" ? "Request timed out" : "Can't reach the server");
  } finally {
    clearTimeout(timer);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (body as ApiError | null)?.error;
    throw new ApiRequestError(res.status, err?.code ?? "http_error", err?.message ?? `Request failed (${res.status})`);
  }
  return body as T;
}

export const api = {
  health: () => call<HealthResponse>("/health", {}, 8_000),
  conversation: () => call<ConversationResponse>("/conversations", { method: "POST" }),
  messages: (id: string) => call<MessagesResponse>(`/conversations/${id}/messages`),
  send: (id: string, content: string) =>
    call<SendMessageResponse>(`/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ content }) }),
  retry: (id: string) => call<RetryResponse>(`/conversations/${id}/retry`, { method: "POST" }),
};
