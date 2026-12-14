import { exportUserData } from "../privacy/export.js";
import { Router, type RequestHandler } from "express";
import { FeedbackRequest, MemoryWrite, UpdateBehaviourProfileRequest, UpdatePreferencesRequest } from "@sf/shared";
import type { ChatService } from "../chat/service.js";
import { validateBody } from "../lib/errors.js";
import type { PreferencesService } from "../proactive/preferences.js";

const wrap =
  (fn: RequestHandler): RequestHandler =>
  (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);

/** The logged-in user's own data: settings, memories (review/correct/delete) and relationship controls. */
export function meRouter(chat: ChatService, prefs: PreferencesService) {
  const r = Router();
  const uid = (res: { locals: Record<string, any> }) => res.locals.userId as string;

  r.get("/preferences", wrap(async (_req, res) => res.json({ preferences: await prefs.get(uid(res)) })));
  r.put("/preferences", validateBody(UpdatePreferencesRequest), wrap(async (req, res) => {
    res.json({ preferences: await prefs.update(uid(res), req.body) });
  }));

  r.post("/preferences/personalization-notice/ack", wrap(async (_req, res) => {
    res.json({ preferences: await prefs.ackPersonalizationNotice(uid(res)) });
  }));

  r.get("/memories", wrap(async (_req, res) => res.json({ memories: await chat.memories.list(uid(res)) })));
  r.post("/memories", validateBody(MemoryWrite), wrap(async (req, res) => {
    res.status(201).json({ memory: await chat.memories.add(uid(res), req.body.text, "web") });
  }));
  r.patch("/memories/:id", validateBody(MemoryWrite), wrap(async (req, res) => {
    res.json({ memory: await chat.memories.update(uid(res), req.params.id!, req.body.text) });
  }));
  r.delete("/memories/:id", wrap(async (req, res) => {
    await chat.memories.remove(uid(res), req.params.id!);
    res.status(204).end();
  }));
  r.get("/memories/:id/revisions", wrap(async (req, res) => {
    res.json({ revisions: await chat.memories.revisions(uid(res), req.params.id!) });
  }));
  r.delete("/memories", wrap(async (_req, res) => {
    await chat.memories.clear(uid(res));
    res.status(204).end();
  }));

  // Suggested memories (only for users who turned personalization on); never used until confirmed.
  r.get("/memory-candidates", wrap(async (_req, res) => res.json({ candidates: await chat.candidates.list(uid(res)) })));
  r.post("/memory-candidates/:id/confirm", wrap(async (req, res) => {
    res.json({ memory: await chat.candidates.confirm(uid(res), req.params.id!) });
  }));
  r.post("/memory-candidates/:id/reject", wrap(async (req, res) => {
    await chat.candidates.reject(uid(res), req.params.id!);
    res.status(204).end();
  }));

  // Reply-style profile (brief §9): what she should adapt to, confirmed by the user.
  r.get("/behaviour-profile", wrap(async (_req, res) => res.json({ profile: await chat.profiles.get(uid(res)) })));
  r.put("/behaviour-profile", validateBody(UpdateBehaviourProfileRequest), wrap(async (req, res) => {
    res.json({ profile: await chat.profiles.update(uid(res), req.body, "user_settings") });
  }));
  r.get("/behaviour-profile/changes", wrap(async (_req, res) => res.json({ changes: await chat.profiles.changes(uid(res)) })));
  r.post("/feedback", validateBody(FeedbackRequest), wrap(async (req, res) => {
    res.status(201).json(await chat.profiles.feedback(uid(res), req.body));
  }));

  // Data export: everything stored about you, as a JSON download.
  r.get("/export", wrap(async (_req, res) => {
    const data = await exportUserData(chat.prisma, uid(res));
    res.setHeader("Content-Disposition", `attachment; filename="special-friend-export-${data.exportedAt.slice(0, 10)}.json"`);
    res.setHeader("Cache-Control", "no-store");
    res.json(data);
  }));

  r.get("/relationship", wrap(async (_req, res) => res.json({ relationship: await chat.relationship.info(uid(res)) })));
  r.post("/relationship/slow-down", wrap(async (_req, res) => res.json({ relationship: await chat.relationship.slowDown(uid(res)) })));
  r.post("/relationship/reset", wrap(async (_req, res) => res.json({ relationship: await chat.relationship.reset(uid(res)) })));
  r.post("/relationship/pause", wrap(async (_req, res) => res.json({ relationship: await chat.relationship.setPaused(uid(res), true) })));
  r.post("/relationship/resume", wrap(async (_req, res) => res.json({ relationship: await chat.relationship.setPaused(uid(res), false) })));
  return r;
}
