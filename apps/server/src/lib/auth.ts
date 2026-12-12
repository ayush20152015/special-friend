import type { RequestHandler } from "express";
import type { PrismaClient } from "@prisma/client";
import { DEV_USER_HEADER } from "@sf/shared";
import { HttpError } from "./errors.js";

/**
 * DEVELOPMENT-ONLY auth. Trusts a user handle sent in the X-Dev-User header and creates the user if needed.
 * Isolated here so real authentication can replace it later without touching routes.
 * Routes only read `res.locals.userId`.
 */
const HANDLE = /^[a-zA-Z0-9_-]{3,40}$/;

export function devAuth(prisma: PrismaClient, opts: { enabled: boolean }): RequestHandler {
  return async (req, res, next) => {
    if (!opts.enabled) return next(new HttpError(501, "auth_not_configured", "Dev auth is disabled in production"));
    const handle = req.header(DEV_USER_HEADER);
    if (!handle || !HANDLE.test(handle)) {
      return next(new HttpError(401, "unauthenticated", `Missing or invalid ${DEV_USER_HEADER} header`));
    }
    try {
      // The handle doubles as a stable id in dev.
      const id = `dev:${handle}`;
      await prisma.user.upsert({ where: { id }, update: {}, create: { id, displayName: handle } });
      res.locals.userId = id;
      next();
    } catch (err) {
      next(err);
    }
  };
}
