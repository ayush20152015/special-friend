import { z } from "zod";

/** API contracts shared by the server and the mobile app. */

export const HealthResponse = z.object({
  status: z.literal("ok"),
  db: z.enum(["ok", "error"]),
  time: z.string(),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export const MessageRole = z.enum(["user", "assistant", "system"]);
export type MessageRole = z.infer<typeof MessageRole>;

export const MAX_MESSAGE_LENGTH = 2000;

export const SendMessageRequest = z.object({
  content: z.string().trim().min(1, "Message cannot be empty").max(MAX_MESSAGE_LENGTH),
});
export type SendMessageRequest = z.infer<typeof SendMessageRequest>;

export const ChatMessage = z.object({
  id: z.string(),
  role: MessageRole,
  content: z.string(),
  createdAt: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const ApiError = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
});
export type ApiError = z.infer<typeof ApiError>;

export const Conversation = z.object({
  id: z.string(),
  characterName: z.string(),
  createdAt: z.string(),
});
export type Conversation = z.infer<typeof Conversation>;

/** POST /conversations — returns the user's conversation with the character (creates it if needed). */
export const ConversationResponse = z.object({ conversation: Conversation });
export type ConversationResponse = z.infer<typeof ConversationResponse>;

/** GET /conversations/:id/messages */
export const MessagesResponse = z.object({ messages: z.array(ChatMessage) });
export type MessagesResponse = z.infer<typeof MessagesResponse>;

/**
 * POST /conversations/:id/messages
 * The user message is always saved. If the AI reply fails, the server answers with an ApiError
 * (502/503/504) and the client can call POST /conversations/:id/retry to get a reply.
 */
export const SendMessageResponse = z.object({ userMessage: ChatMessage, reply: ChatMessage });
export type SendMessageResponse = z.infer<typeof SendMessageResponse>;

export const RetryResponse = z.object({ reply: ChatMessage });
export type RetryResponse = z.infer<typeof RetryResponse>;

/** Dev-only auth header. Replace with real auth before any public release. */
export const DEV_USER_HEADER = "x-dev-user";

/** Shared access key header required by deployed servers (see server auth.ts). */
export const APP_KEY_HEADER = "x-app-key";
