import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { FakeProvider, jwtCfg, makeApp, prisma, resetDb, signUp } from "./helpers.js";
import { signToken } from "../src/auth/jwt.js";

const app = makeApp(new FakeProvider());

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

describe("signup", () => {
  it("creates an account, returns a token, and never stores the plain password", async () => {
    const res = await request(app).post("/auth/signup").send({ email: "  Ravi@Example.com ", password: "password123", displayName: "Ravi" });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: "ravi@example.com", displayName: "Ravi" });
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(typeof res.body.token).toBe("string");

    const row = await prisma.user.findUnique({ where: { email: "ravi@example.com" } });
    expect(row!.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(row!.passwordHash).not.toContain("password123");
  });

  it("rejects a duplicate email (case-insensitive)", async () => {
    await signUp(app, "ravi");
    const res = await request(app).post("/auth/signup").send({ email: "RAVI@example.com", password: "password123", displayName: "R" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("email_taken");
  });

  it("validates email and password length", async () => {
    expect((await request(app).post("/auth/signup").send({ email: "nope", password: "password123", displayName: "x" })).status).toBe(400);
    expect((await request(app).post("/auth/signup").send({ email: "a@b.co", password: "short", displayName: "x" })).status).toBe(400);
  });
});

describe("login", () => {
  it("logs in with the right password", async () => {
    await signUp(app, "ravi");
    const res = await request(app).post("/auth/login").send({ email: "ravi@example.com", password: "password123" });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe("ravi@example.com");
  });

  it("gives the same error for a wrong password and an unknown email", async () => {
    await signUp(app, "ravi");
    const wrong = await request(app).post("/auth/login").send({ email: "ravi@example.com", password: "wrongpass1" });
    const unknown = await request(app).post("/auth/login").send({ email: "ghost@example.com", password: "wrongpass1" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
  });
});

describe("protected routes", () => {
  it("GET /auth/me returns the user for a valid token", async () => {
    const u = await signUp(app, "ravi");
    const res = await u.get("/auth/me");
    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(u.userId);
  });

  it("rejects missing, malformed, tampered, wrong-secret and expired tokens", async () => {
    const u = await signUp(app, "ravi");
    const bad = [
      undefined,
      "Bearer",
      "Basic abc",
      `Bearer ${u.token.slice(0, -2)}xx`,
      `Bearer ${jwt.sign({}, "some-other-secret-that-is-long-enough!!", { subject: u.userId, issuer: "special-friend" })}`,
      `Bearer ${signToken({ ...jwtCfg, expiresIn: "-1s" }, u.userId)}`,
      `Bearer ${jwt.sign({ sub: u.userId, iss: "special-friend" }, "", { algorithm: "none" } as any)}`,
    ];
    for (const h of bad) {
      const req = request(app).post("/conversations");
      const res = await (h ? req.set("Authorization", h) : req);
      expect(res.status, `header: ${h}`).toBe(401);
    }
  });

  it("rejects a valid token for a deleted user", async () => {
    const u = await signUp(app, "ravi");
    await prisma.user.delete({ where: { id: u.userId } });
    expect((await u.post("/conversations")).status).toBe(401);
  });

  it("DELETE /auth/me removes the account and its data", async () => {
    const u = await signUp(app, "ravi");
    await u.post("/conversations");
    const res = await request(app).delete("/auth/me").set("Authorization", `Bearer ${u.token}`);
    expect(res.status).toBe(204);
    expect(await prisma.user.count({ where: { id: u.userId } })).toBe(0);
    expect(await prisma.conversation.count({ where: { userId: u.userId } })).toBe(0);
    expect((await u.get("/auth/me")).status).toBe(401);
  });

  it("leaves /health open", async () => {
    expect((await request(app).get("/health")).status).toBe(200);
  });
});
