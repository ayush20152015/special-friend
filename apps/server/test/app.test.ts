import { describe, expect, it } from "vitest";
import request from "supertest";
import express from "express";
import { SendMessageRequest } from "@sf/shared";
import { createApp } from "../src/app.js";
import { errorHandler, validateBody } from "../src/lib/errors.js";
import { loadEnv } from "../src/lib/env.js";

describe("GET /health", () => {
  it("returns ok when the database is reachable", async () => {
    const res = await request(createApp({ checkDb: async () => true })).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "ok", db: "ok" });
  });

  it("returns 503 when the database is down", async () => {
    const res = await request(createApp({ checkDb: async () => false })).get("/health");
    expect(res.status).toBe(503);
    expect(res.body.db).toBe("error");
  });
});

describe("error handling", () => {
  const app = createApp({ checkDb: async () => true });

  it("returns a JSON 404 for unknown routes", async () => {
    const res = await request(app).get("/nope");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("not_found");
  });

  it("rejects malformed JSON", async () => {
    const res = await request(app).post("/health").set("Content-Type", "application/json").send("{bad");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_json");
  });
});

describe("validateBody", () => {
  const app = express();
  app.use(express.json());
  app.post("/echo", validateBody(SendMessageRequest), (req, res) => res.json(req.body));
  app.use(errorHandler);

  it("accepts and trims a valid message", async () => {
    const res = await request(app).post("/echo").send({ content: "  hello  " });
    expect(res.status).toBe(200);
    expect(res.body.content).toBe("hello");
  });

  it("rejects an empty message", async () => {
    const res = await request(app).post("/echo").send({ content: "   " });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });
});

describe("loadEnv", () => {
  it("requires JWT_SECRET in production", () => {
    expect(() => loadEnv({ DATABASE_URL: "postgresql://x@y/z", NODE_ENV: "production" })).toThrow(/JWT_SECRET/);
  });

  it("rejects a short JWT_SECRET", () => {
    expect(() => loadEnv({ DATABASE_URL: "postgresql://x@y/z", JWT_SECRET: "short" })).toThrow(/JWT_SECRET/);
  });

  it("rejects a missing DATABASE_URL without leaking values", () => {
    expect(() => loadEnv({ PORT: "4000" })).toThrow(/DATABASE_URL/);
  });

  it("trims secrets pasted with a trailing newline or spaces", () => {
    const token = "a1b2".repeat(16);
    const env = loadEnv({ DATABASE_URL: "postgresql://x@y/z", CLAUDE_CONNECTOR_TOKEN: `${token}\n`, JWT_SECRET: `  ${"s".repeat(40)} ` });
    expect(env.CLAUDE_CONNECTOR_TOKEN).toBe(token);
    expect(env.JWT_SECRET).toBe("s".repeat(40));
  });
});
