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
/**
 * Dev-only identity + shared access code. Real auth replaces this later; this is the only place
 * the app decides who the user is.
 * - Native dev builds can preset both via EXPO_PUBLIC_DEV_USER / EXPO_PUBLIC_APP_KEY.
 * - The public website never bundles the code: the user types it on the sign-in screen and it is
 *   kept in this browser's localStorage.
 */
export interface Credentials {
  name: string;
  accessCode?: string;
}

const STORAGE_KEY = "sf.credentials";
const storage = typeof localStorage !== "undefined" ? localStorage : null;

let creds: Credentials | null = process.env.EXPO_PUBLIC_DEV_USER
  ? { name: process.env.EXPO_PUBLIC_DEV_USER, accessCode: process.env.EXPO_PUBLIC_APP_KEY }
  : null;

export const NAME_PATTERN = /^[a-zA-Z0-9_-]{3,40}$/;

export function loadCredentials(): Credentials | null {
  if (creds) return creds;
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (raw) creds = JSON.parse(raw) as Credentials;
  } catch {
    creds = null;
  }
  return creds;
}

export function saveCredentials(c: Credentials) {
  creds = c;
  storage?.setItem(STORAGE_KEY, JSON.stringify(c));
}

export function clearCredentials() {
  creds = null;
  storage?.removeItem(STORAGE_KEY);
}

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
        ...(creds ? { [DEV_USER_HEADER]: creds.name } : {}),
        ...(creds?.accessCode ? { [APP_KEY_HEADER]: creds.accessCode } : {}),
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
