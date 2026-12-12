// Integration tests use their own Postgres schema ("test") so dev data is never touched.
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgresql://sf:sf_dev_password@localhost:5432/special_friend?schema=test";
