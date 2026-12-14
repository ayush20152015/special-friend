import type {
  ApiError,
  AuthResponse,
  ConversationResponse,
  HealthResponse,
  LoginRequest,
  MeResponse,
  MemoriesResponse,
  MemoryCandidate,
  MemoryItem,
  MessagesResponse,
  Preferences,
  RelationshipInfo,
  UpdatePreferencesRequest,
  PublicUser,
  RetryResponse,
  SendMessageResponse,
  SignupRequest,
  BehaviourProfile,
  UpdateBehaviourProfileRequest,
} from "@sf/shared";

export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:4000";

/**
 * Session = the JWT from /auth/login or /auth/signup.
 * Web keeps it in localStorage so a reload stays logged in. Native keeps it in memory for now
 * (expo-secure-store is the right home for it once there are native builds).
 */
const TOKEN_KEY = "sf.token";
const storage = typeof localStorage !== "undefined" ? localStorage : null;
let token: string | null = storage?.getItem(TOKEN_KEY) ?? null;

export const hasSession = () => token !== null;

function setToken(t: string | null) {
  token = t;
  if (t) storage?.setItem(TOKEN_KEY, t);
  else storage?.removeItem(TOKEN_KEY);
}

export const logout = () => setToken(null);

export class ApiRequestError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}, timeoutMs = 75_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
      signal: controller.signal,
    });
  } catch (e) {
    throw new ApiRequestError(0, "network_error", (e as Error).name === "AbortError" ? "Request timed out" : "Can't reach the server");
  } finally {
    clearTimeout(timer);
  }
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    const err = (body as ApiError | null)?.error;
    throw new ApiRequestError(res.status, err?.code ?? "http_error", err?.message ?? `Request failed (${res.status})`, err?.details);
  }
  return body as T;
}

async function authenticate(path: string, body: SignupRequest | LoginRequest): Promise<PublicUser> {
  const res = await call<AuthResponse>(path, { method: "POST", body: JSON.stringify(body) });
  setToken(res.token);
  return res.user;
}

export const api = {
  health: () => call<HealthResponse>("/health", {}, 8_000),
  signup: (b: SignupRequest) => authenticate("/auth/signup", b),
  login: (b: LoginRequest) => authenticate("/auth/login", b),
  me: () => call<MeResponse>("/auth/me"),
  conversation: () => call<ConversationResponse>("/conversations", { method: "POST" }),
  messages: (id: string) => call<MessagesResponse>(`/conversations/${id}/messages`),
  send: (id: string, content: string) =>
    call<SendMessageResponse>(`/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ content }) }),
  retry: (id: string) => call<RetryResponse>(`/conversations/${id}/retry`, { method: "POST" }),
  deleteAccount: async () => {
    await call<void>("/auth/me", { method: "DELETE" });
    setToken(null);
  },

  preferences: () => call<{ preferences: Preferences }>("/me/preferences"),
  ackPersonalizationNotice: () =>
    call<{ preferences: Preferences }>("/me/preferences/personalization-notice/ack", { method: "POST" }),
  updatePreferences: (b: UpdatePreferencesRequest) =>
    call<{ preferences: Preferences }>("/me/preferences", { method: "PUT", body: JSON.stringify(b) }),

  memories: () => call<MemoriesResponse>("/me/memories"),
  addMemory: (text: string) => call<{ memory: MemoryItem }>("/me/memories", { method: "POST", body: JSON.stringify({ text }) }),
  editMemory: (id: string, text: string) =>
    call<{ memory: MemoryItem }>(`/me/memories/${id}`, { method: "PATCH", body: JSON.stringify({ text }) }),
  deleteMemory: (id: string) => call<void>(`/me/memories/${id}`, { method: "DELETE" }),
  clearMemories: () => call<void>("/me/memories", { method: "DELETE" }),

  candidates: () => call<{ candidates: MemoryCandidate[] }>("/me/memory-candidates"),
  confirmCandidate: (id: string) => call<{ memory: MemoryItem }>(`/me/memory-candidates/${id}/confirm`, { method: "POST" }),
  rejectCandidate: (id: string) => call<void>(`/me/memory-candidates/${id}/reject`, { method: "POST" }),

  behaviourProfile: () => call<{ profile: BehaviourProfile }>("/me/behaviour-profile"),
  updateBehaviourProfile: (b: UpdateBehaviourProfileRequest) =>
    call<{ profile: BehaviourProfile }>("/me/behaviour-profile", { method: "PUT", body: JSON.stringify(b) }),

  relationship: () => call<{ relationship: RelationshipInfo }>("/me/relationship"),
  relationshipAction: (action: "slow-down" | "reset" | "pause" | "resume") =>
    call<{ relationship: RelationshipInfo }>(`/me/relationship/${action}`, { method: "POST" }),
};
