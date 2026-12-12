// Integration tests use their own Postgres schema ("test") so dev data is never touched.
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgresql://sf:sf_dev_password@localhost:5432/special_friend?schema=test";

// Cache tests use Redis logical DB 15 (flushed between tests) with their own key prefix.
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/15";
