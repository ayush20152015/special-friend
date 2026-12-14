import { z } from "zod";

/** API contracts shared by the server and the mobile app. */

export const HealthResponse = z.object({
  status: z.literal("ok"),
  db: z.enum(["ok", "error"]),
  /** Redis cache: optional; "down" degrades to Postgres and doesn't fail health. */
  cache: z.enum(["ok", "down", "disabled"]).optional(),
  /** Telegram webhook state as last reported by Telegram (no secrets, no message content). */
  telegram: z
    .object({
      webhook: z.enum(["ok", "repaired", "wrong_url", "delivery_errors", "unreachable", "unknown"]),
      pendingUpdates: z.number().nullable(),
      lastError: z.string().nullable(),
      lastErrorAt: z.string().nullable(),
      checkedAt: z.string().nullable(),
      repairs: z.number(),
      checkError: z.string().nullable().optional(),
      lastUpdateAt: z.string().nullable().optional(),
      lastOutcome: z.string().nullable().optional(),
      lastFailure: z.string().nullable().optional(),
      updatesHandled: z.number().optional(),
    })
    .optional(),
  /** Optional parts: which embedding model and behaviour controller are in use, and the last nightly run. */
  components: z
    .object({
      embeddings: z.string(),
      behaviour: z.string(),
      /** Claude session connector: online = a session polled in the last 90 s. Counts only. */
      connector: z
        .object({
          online: z.boolean(),
          lastPollAt: z.string().nullable(),
          pending: z.number(),
          answered: z.number(),
          timedOut: z.number(),
          skippedOffline: z.number(),
        })
        .optional(),
      nightly: z.object({ status: z.string(), runDate: z.string(), finishedAt: z.string().nullable() }).nullable(),
    })
    .optional(),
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

// ---------- Auth ----------

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

const Email = z.string().trim().toLowerCase().email("Enter a valid email").max(254);
const Password = z
  .string()
  .min(PASSWORD_MIN, `Password must be at least ${PASSWORD_MIN} characters`)
  .max(PASSWORD_MAX, `Password must be at most ${PASSWORD_MAX} characters`);

export const SignupRequest = z.object({
  email: Email,
  password: Password,
  displayName: z.string().trim().min(1, "Enter a name").max(40),
});
export type SignupRequest = z.infer<typeof SignupRequest>;

export const LoginRequest = z.object({ email: Email, password: z.string().min(1).max(PASSWORD_MAX) });
export type LoginRequest = z.infer<typeof LoginRequest>;

export const PublicUser = z.object({ id: z.string(), email: z.string(), displayName: z.string() });
export type PublicUser = z.infer<typeof PublicUser>;

/** Response for signup and login. Send the token as `Authorization: Bearer <token>`. */
export const AuthResponse = z.object({ token: z.string(), user: PublicUser });
export type AuthResponse = z.infer<typeof AuthResponse>;

export const MeResponse = z.object({ user: PublicUser });
export type MeResponse = z.infer<typeof MeResponse>;

// ---------- Settings: notifications, quiet hours, timezone ----------

/** "HH:MM" in 24-hour time. */
export const TimeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM, e.g. 08:30");

export const NotificationPrefs = z.object({
  /** Master switch for every app-initiated message (/pause, /resume). */
  enabled: z.boolean().default(true),
  morningTime: TimeOfDay.nullable().default("08:30"),
  nightTime: TimeOfDay.nullable().default("22:30"),
  checkIns: z.boolean().default(true),
  /** Max app-initiated messages per local day. */
  maxPerDay: z.number().int().min(0).max(5).default(3),
  /** May proactive messages refer to recent conversation? Otherwise a generic message is used. */
  useContext: z.boolean().default(true),
});
export type NotificationPrefs = z.infer<typeof NotificationPrefs>;

export const QuietHours = z.object({ start: TimeOfDay, end: TimeOfDay }).nullable();
export type QuietHours = z.infer<typeof QuietHours>;
export const DEFAULT_QUIET_HOURS = { start: "23:30", end: "07:30" } as const;
export const DEFAULT_TIMEZONE = "Asia/Kolkata";

export const Preferences = z.object({
  timezone: z.string(),
  notifications: NotificationPrefs,
  quietHours: QuietHours,
  /** Consent to suggest memories from conversations. Off by default. */
  personalization: z.boolean(),
  /** True until the user has been told that personalization is on (shown once). */
  personalizationNoticePending: z.boolean().optional(),
});
export type Preferences = z.infer<typeof Preferences>;

export const UpdatePreferencesRequest = z.object({
  timezone: z.string().min(1).max(64).optional(),
  notifications: NotificationPrefs.partial().optional(),
  quietHours: QuietHours.optional(),
  personalization: z.boolean().optional(),
});
export type UpdatePreferencesRequest = z.infer<typeof UpdatePreferencesRequest>;

// ---------- User memories (facts the user asked her to remember) ----------

export const MEMORY_MAX_LENGTH = 300;

export const MemorySource = z.enum(["chat", "telegram_command", "web", "suggestion"]);
export type MemorySource = z.infer<typeof MemorySource>;

export const MemoryItem = z.object({
  id: z.string(),
  text: z.string(),
  category: z.string(),
  /** Where it came from (provenance). */
  source: z.string(),
  /** 1 = original; higher = corrected (see revisions). */
  version: z.number().int(),
  lastConfirmedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type MemoryItem = z.infer<typeof MemoryItem>;

export const MemoryWrite = z.object({ text: z.string().trim().min(2).max(MEMORY_MAX_LENGTH) });
export type MemoryWrite = z.infer<typeof MemoryWrite>;

export const MemoriesResponse = z.object({ memories: z.array(MemoryItem) });
export type MemoriesResponse = z.infer<typeof MemoriesResponse>;

export const MemoryRevision = z.object({
  version: z.number().int(),
  previousText: z.string(),
  newText: z.string(),
  reason: z.string(),
  createdAt: z.string(),
});
export type MemoryRevision = z.infer<typeof MemoryRevision>;

/** Something the app thinks it learned; shown for confirmation, never used until confirmed. */
export const MemoryCandidate = z.object({
  id: z.string(),
  text: z.string(),
  category: z.string(),
  confidence: z.number(),
  /** Set when confirming it would correct an existing memory. */
  replacesMemoryText: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
});
export type MemoryCandidate = z.infer<typeof MemoryCandidate>;

// ---------- Relationship ----------

export const RelationshipInfo = z.object({
  stage: z.number().int(),
  stageName: z.string(),
  totalStages: z.number().int(),
  paused: z.boolean(),
  explanation: z.string(),
});
export type RelationshipInfo = z.infer<typeof RelationshipInfo>;

// ---------------------------------------------------------------------------------------------------
// Behaviour Controller contract (mirrors ml/schemas/behaviour_output.v1.json; a server test keeps them in sync)

export const EMOTIONS = [
  "happy", "sad", "angry", "anxious", "excited", "lonely",
  "confused", "neutral", "frustrated", "disappointed", "grateful", "embarrassed",
] as const;
export const USER_INTENTS = [
  "sharing", "asking", "venting", "joking", "seeking_advice", "affection",
  "greeting", "goodbye", "requesting_space", "correcting_memory", "giving_feedback",
] as const;
export const RESPONSE_INTENTS = [
  "emotional_support", "casual_chat", "celebration", "playful_banter", "romantic_response",
  "ask_followup", "give_advice", "apologize", "disagree_respectfully", "comfort", "share_character_story",
] as const;
export const URGENCY = ["low", "medium", "high"] as const;
export const STYLE_SCORES = [
  "emotion_intensity", "empathy", "playfulness", "romance", "teasing", "curiosity", "expressiveness", "diversity",
] as const;

const unit = z.number().min(0).max(1);
export const BehaviourSignals = z.object({
  schema_version: z.literal("behaviour-output-v1"),
  user_emotion: z.array(z.enum(EMOTIONS)).min(1),
  emotion_intensity: unit,
  user_intent: z.array(z.enum(USER_INTENTS)).min(1),
  response_intent: z.enum(RESPONSE_INTENTS),
  empathy: unit,
  playfulness: unit,
  romance: unit,
  teasing: unit,
  curiosity: unit,
  expressiveness: unit,
  diversity: unit,
  urgency: z.enum(URGENCY),
  confidence: unit,
  fallback: z.boolean(),
  model_version: z.string().min(1),
}).strict();
export type BehaviourSignals = z.infer<typeof BehaviourSignals>;
export type ResponseIntent = (typeof RESPONSE_INTENTS)[number];

// User behaviour profile (brief §9): stable, user-confirmable communication preferences.
export const ReplyLength = z.enum(["short", "medium", "long"]);
export const ReplyLanguage = z.enum(["auto", "english", "hinglish", "hindi"]);
export const RomanceLevel = z.enum(["off", "subtle", "normal"]);
export const BehaviourPreferences = z.object({
  language: ReplyLanguage,
  responseLength: ReplyLength,
  /** 0 = serious, 1 = lots of jokes and teasing */
  humour: unit,
  romance: RomanceLevel,
});
export type BehaviourPreferences = z.infer<typeof BehaviourPreferences>;
export const ProfileEvidence = z.object({
  source: z.string(),
  confidence: unit,
  userConfirmed: z.boolean(),
  lastConfirmedAt: z.string(),
});
export const BehaviourProfile = z.object({
  version: z.number().int().min(0),
  preferences: BehaviourPreferences,
  evidence: z.record(z.string(), ProfileEvidence),
});
export type BehaviourProfile = z.infer<typeof BehaviourProfile>;
export const UpdateBehaviourProfileRequest = BehaviourPreferences.partial().strict();
export type UpdateBehaviourProfileRequest = z.infer<typeof UpdateBehaviourProfileRequest>;

export const FEEDBACK_KINDS = [
  "thumbs_up", "thumbs_down", "too_long", "too_short", "less_playful", "more_playful", "less_romantic", "more_romantic",
] as const;
export const FeedbackRequest = z.object({
  kind: z.enum(FEEDBACK_KINDS),
  messageId: z.string().uuid().optional(),
}).strict();
export type FeedbackRequest = z.infer<typeof FeedbackRequest>;
