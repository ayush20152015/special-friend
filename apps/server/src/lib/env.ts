import { z } from "zod";

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().url(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LLM_PROVIDER: z.enum(["mock", "gemini"]).default("mock"),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default("gemini-flash-latest"),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
  APP_ACCESS_KEY: z.string().min(16).optional(),
  HISTORY_TURNS: z.coerce.number().int().positive().max(50).default(20),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    // Print only variable names, never values.
    const names = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Invalid environment configuration: ${names}`);
  }
  if (parsed.data.NODE_ENV === "production" && !parsed.data.APP_ACCESS_KEY) {
    throw new Error("APP_ACCESS_KEY is required in production");
  }
  return parsed.data;
}
