import { z } from "zod";

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().url(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LLM_PROVIDER: z.enum(["mock", "gemini"]).default("mock"),
  GEMINI_API_KEY: z.string().trim().optional(),
  GEMINI_MODEL: z.string().default("gemini-flash-latest"),
  /** Comma-separated models tried in order when the main one fails or is rate-limited (each has its own free quota). */
  GEMINI_FALLBACK_MODELS: z.string().default("gemini-flash-lite-latest,gemini-3.1-flash-lite"),
  /** Optional ML Behaviour Controller service (ml/scripts/serve.py). Unset = rules controller. */
  BEHAVIOUR_SERVICE_URL: z.string().url().optional(),
  BEHAVIOUR_TIMEOUT_MS: z.coerce.number().int().min(100).default(1500),
  /** Bearer token for the ML service (its SF_BEHAVIOUR_TOKEN). */
  BEHAVIOUR_SERVICE_TOKEN: z.string().trim().min(16).optional(),
  /** Claude session connector (MCP at /mcp). Set to turn it on; the session writes replies, Gemini is the backup. */
  CLAUDE_CONNECTOR_TOKEN: z.string().trim().regex(/^[A-Za-z0-9_-]{32,256}$/, "32-256 letters, digits, _ or -").optional(),
  /** How long a message waits for the Claude session before the backup replies. */
  CLAUDE_CONNECTOR_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(300_000).default(90_000),
  /** Bearer token for POST /internal/personalization/run (the nightly GitHub Action). Unset = endpoint off. */
  PERSONALIZATION_JOB_SECRET: z.string().trim().min(32).optional(),
  /** Days to keep feedback events and per-message behaviour labels (pruned by the nightly job). 0 = forever. */
  RETENTION_DAYS: z.coerce.number().int().min(0).default(180),
  /** Comma-separated browser origins allowed to call the API (e.g. the website). Unset = any origin. */
  CORS_ORIGINS: z.string().optional(),
  /** Per model. Three models in a row must fit in the website's 75 s request timeout. */
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
  JWT_SECRET: z.string().trim().min(32).optional(),
  JWT_EXPIRES_IN: z.string().default("7d"),
  TELEGRAM_BOT_TOKEN: z.string().trim().min(20).optional(),
  TELEGRAM_WEBHOOK_SECRET: z.string().trim().regex(/^[A-Za-z0-9_-]{16,256}$/, "letters, digits, _ or -, 16-256 chars").optional(),
  /** Public https URL of this server, for registering the Telegram webhook. Render sets RENDER_EXTERNAL_URL. */
  PUBLIC_URL: z.string().url().optional(),
  RENDER_EXTERNAL_URL: z.string().url().optional(),
  SCHEDULER_INTERVAL_MS: z.coerce.number().int().min(10_000).default(60_000),
  /** Ping our own public /health this often so the free Render instance doesn't sleep. 0 = off. Default: on Render only. */
  KEEP_AWAKE_INTERVAL_MS: z.coerce.number().int().min(0).optional(),
  /** How often to ask Telegram for the webhook's state and repair it if needed. */
  TELEGRAM_WATCHDOG_INTERVAL_MS: z.coerce.number().int().min(60_000).default(10 * 60_000),
  /** Semantic retrieval. Defaults to gemini when LLM_PROVIDER=gemini, else the offline mock. */
  EMBEDDING_PROVIDER: z.enum(["gemini", "mock", "off"]).optional(),
  EMBEDDING_MODEL: z.string().default("gemini-embedding-001"),
  MEMORY_MIN_SIMILARITY: z.coerce.number().min(0).max(1).optional(),
  LORE_MIN_SIMILARITY: z.coerce.number().min(0).max(1).optional(),
  /** Optional Redis/Key Value cache. Without it everything reads Postgres. */
  REDIS_URL: z.string().regex(/^rediss?:\/\//, "redis:// or rediss:// URL").optional(),
  REDIS_KEY_PREFIX: z.string().max(32).default("sf:"),
  CACHE_RECENT_MAX: z.coerce.number().int().min(10).max(200).default(50),
  CACHE_RECENT_TTL_S: z.coerce.number().int().positive().default(86_400),
  CACHE_SESSION_TTL_S: z.coerce.number().int().positive().default(7_200),
  CACHE_PROFILE_TTL_S: z.coerce.number().int().positive().default(3_600),
  CACHE_BEHAVIOUR_TTL_S: z.coerce.number().int().positive().default(3_600),
  CACHE_RESPONSE_TTL_S: z.coerce.number().int().positive().default(3_600),
  DAILY_MESSAGE_LIMIT: z.coerce.number().int().positive().default(100),
  HISTORY_TURNS: z.coerce.number().int().positive().max(50).default(20),
});

export type Env = z.infer<typeof EnvSchema> & { JWT_SECRET: string };

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    // Print only variable names, never values.
    const names = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Invalid environment configuration: ${names}`);
  }
  if (!parsed.data.JWT_SECRET) {
    if (parsed.data.NODE_ENV === "production") throw new Error("JWT_SECRET is required in production");
    // Local dev only: a fixed, clearly-fake secret so tokens survive server restarts.
    parsed.data.JWT_SECRET = "dev-only-insecure-jwt-secret-change-me-0000";
  }
  return parsed.data as Env;
}
