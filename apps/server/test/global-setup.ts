import { execSync } from "node:child_process";
import { TEST_DATABASE_URL } from "./test-db";

export default function setup() {
  // Apply the same migrations production uses to the test schema.
  try {
    execSync("npx prisma migrate deploy", { stdio: "pipe", env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL } });
  } catch (e: any) {
    throw new Error(`Test DB migration failed. Is Postgres running (npm run db:up)?\n${e.stderr?.toString() ?? e}`);
  }
}
