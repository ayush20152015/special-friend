import { timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import type { PrismaClient } from "@prisma/client";
import { APP_KEY_HEADER, DEV_USER_HEADER } from "@sf/shared";
import { HttpError } from "./errors.js";

/**
 * DEVELOPMENT/PREVIEW auth. Trusts a user handle sent in the X-Dev-User header and creates the user if needed.
 * Isolated here so real authentication can replace it later without touching routes.
 * Routes only read `res.locals.userId`.
 *
 * When `accessKey` is set (always on a deployed server), every request must also send a matching
 * X-App-Key header. This keeps strangers from using the public URL and spending LLM credits.
 * It is a shared key, not per-user security: replace with real auth before a public launch.
 */
const HANDLE = /^[a-zA-Z0-9_-]{3,40}$/;

function keyMatches(given: string | undefined, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function devAuth(prisma: PrismaClient, opts: { enabled: boolean; accessKey?: string }): RequestHandler {
  return async (req, res, next) => {
    if (!opts.enabled) return next(new HttpError(501, "auth_not_configured", "Set APP_ACCESS_KEY to enable access in production"));
    if (opts.accessKey && !keyMatches(req.header(APP_KEY_HEADER), opts.accessKey)) {
      return next(new HttpError(401, "invalid_app_key", "Missing or invalid app key"));
    }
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
