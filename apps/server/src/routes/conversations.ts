import { Router, type RequestHandler } from "express";
import { SendMessageRequest } from "@sf/shared";
import type { ChatService } from "../chat/service.js";
import { validateBody } from "../lib/errors.js";

const wrap =
  (fn: RequestHandler): RequestHandler =>
  (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);

export function conversationsRouter(chat: ChatService) {
  const r = Router();

  r.post("/conversations", wrap(async (_req, res) => {
    res.json({ conversation: await chat.getOrCreateConversation(res.locals.userId) });
  }));

  r.get("/conversations/:id/messages", wrap(async (req, res) => {
    res.json({ messages: await chat.listMessages(res.locals.userId, req.params.id!) });
  }));

  r.post("/conversations/:id/messages", validateBody(SendMessageRequest), wrap(async (req, res) => {
    res.status(201).json(await chat.sendMessage(res.locals.userId, req.params.id!, req.body.content));
  }));

  r.post("/conversations/:id/retry", wrap(async (req, res) => {
    res.status(201).json(await chat.retry(res.locals.userId, req.params.id!));
  }));

  return r;
}
