import type { RequestHandler } from "express";
import type { PrismaClient } from "@prisma/client";
import { HttpError } from "../lib/errors.js";
import { verifyToken, type JwtConfig } from "./jwt.js";

/**
 * Requires `Authorization: Bearer <jwt>`. On success sets `res.locals.userId`;
 * routes rely only on that, never on anything the client claims about itself.
 */
export function requireAuth(prisma: PrismaClient, jwtCfg: JwtConfig): RequestHandler {
  return async (req, res, next) => {
    const header = req.header("authorization") ?? "";
    const [scheme, token] = header.split(" ");
    const userId = scheme === "Bearer" && token ? verifyToken(jwtCfg, token) : null;
    if (!userId) return next(new HttpError(401, "unauthenticated", "Please log in"));
    try {
      // Token may outlive the account (e.g. deleted user).
      const exists = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
      if (!exists) return next(new HttpError(401, "unauthenticated", "Please log in again"));
      res.locals.userId = userId;
      next();
    } catch (err) {
      next(err);
    }
  };
}
