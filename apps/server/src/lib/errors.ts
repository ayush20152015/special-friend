import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError, type ZodSchema } from "zod";
import type { ApiError } from "@sf/shared";

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

/** Validates req.body against a schema; replaces body with the parsed value. */
export const validateBody =
  (schema: ZodSchema): RequestHandler =>
  (req, _res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      return next(new HttpError(400, "validation_error", "Invalid request body", result.error.flatten()));
    }
    req.body = result.data;
    next();
  };

export const notFound: RequestHandler = (_req, _res, next) =>
  next(new HttpError(404, "not_found", "Route not found"));

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  let status = 500;
  let body: ApiError = { error: { code: "internal_error", message: "Something went wrong" } };

  if (err instanceof HttpError) {
    status = err.status;
    body = { error: { code: err.code, message: err.message, details: err.details } };
  } else if (err instanceof ZodError) {
    status = 400;
    body = { error: { code: "validation_error", message: "Invalid input", details: err.flatten() } };
  } else if (err?.type === "entity.parse.failed") {
    status = 400;
    body = { error: { code: "invalid_json", message: "Malformed JSON body" } };
  } else if (err?.type === "entity.too.large") {
    status = 413;
    body = { error: { code: "payload_too_large", message: "Request body too large" } };
  } else {
    // Log the error type/message only — never request bodies (may contain private chat content).
    console.error("[error]", err?.name ?? "Error", err?.message);
  }
  res.status(status).json(body);
};
