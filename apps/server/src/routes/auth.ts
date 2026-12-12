import { Router, type RequestHandler } from "express";
import { LoginRequest, SignupRequest } from "@sf/shared";
import type { AuthService } from "../auth/service.js";
import { validateBody } from "../lib/errors.js";

const wrap =
  (fn: RequestHandler): RequestHandler =>
  (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);

export function authRouter(auth: AuthService, requireAuth: RequestHandler) {
  const r = Router();
  r.post("/auth/signup", validateBody(SignupRequest), wrap(async (req, res) => {
    res.status(201).json(await auth.signup(req.body));
  }));
  r.post("/auth/login", validateBody(LoginRequest), wrap(async (req, res) => {
    res.json(await auth.login(req.body));
  }));
  r.get("/auth/me", requireAuth, wrap(async (_req, res) => {
    res.json({ user: await auth.me(res.locals.userId) });
  }));
  r.delete("/auth/me", requireAuth, wrap(async (_req, res) => {
    await auth.deleteAccount(res.locals.userId);
    res.status(204).end();
  }));
  return r;
}
