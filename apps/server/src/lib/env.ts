import { z } from "zod";

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().url(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LLM_PROVIDER: z.enum(["mock", "gemini"]).default("mock"),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default("gemini-flash-latest"),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
  JWT_SECRET: z.string().min(32).optional(),
  JWT_EXPIRES_IN: z.string().default("7d"),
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
