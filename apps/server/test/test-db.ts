// Integration tests use their own database so dev data is never touched. (A separate database rather
// than a schema, because extension types like pgvector's live in the public schema.)
// `prisma migrate deploy` in global-setup creates it if missing.
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgresql://sf:sf_dev_password@localhost:5432/special_friend_test";

// Cache tests use Redis logical DB 15 (flushed between tests) with their own key prefix.
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/15";
