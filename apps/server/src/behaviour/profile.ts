import type { Prisma, PrismaClient } from "@prisma/client";
import {
  BehaviourPreferences,
  BehaviourProfile,
  ProfileEvidence,
  type FeedbackRequest,
  type UpdateBehaviourProfileRequest,
} from "@sf/shared";
import { noCache, type Cache } from "../cache/cache.js";
import { HttpError } from "../lib/errors.js";

/**
 * Versioned user behaviour profile (brief §9, layer 2). Explicit settings and feedback are user-confirmed and
 * always win; every change bumps the version and is logged with its evidence. Cached in Redis under
 * user:{id}:behaviour and invalidated after every durable write.
 */
export const DEFAULT_PREFERENCES: BehaviourPreferences = { language: "auto", responseLength: "medium", humour: 0.5, romance: "normal" };
export const BEHAVIOUR_CACHE_VERSION = 1;

const asRecord = (raw: unknown): Record<string, unknown> =>
  raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};

/**
 * Stored preferences, checked field by field: a missing, null or invalid setting gets its default and the
 * others are kept, so one bad value can't turn a user's "no romance" back on.
 */
export function readBehaviourPreferences(raw: unknown): BehaviourPreferences {
  const stored = asRecord(raw);
  const f = BehaviourPreferences.shape;
  return {
    language: f.language.safeParse(stored.language).data ?? DEFAULT_PREFERENCES.language,
    responseLength: f.responseLength.safeParse(stored.responseLength).data ?? DEFAULT_PREFERENCES.responseLength,
    humour: f.humour.safeParse(stored.humour).data ?? DEFAULT_PREFERENCES.humour,
    romance: f.romance.safeParse(stored.romance).data ?? DEFAULT_PREFERENCES.romance,
  };
}

/** Stored evidence without entries that are null or incomplete. */
function readEvidence(raw: unknown): BehaviourProfile["evidence"] {
  return Object.fromEntries(
    Object.entries(asRecord(raw)).flatMap(([k, v]) => {
      const e = ProfileEvidence.safeParse(v);
      return e.success ? [[k, e.data] as const] : [];
    }),
  );
}

const LENGTHS = ["short", "medium", "long"] as const;
const ROMANCE = ["off", "subtle", "normal"] as const;
const step = <T extends string>(list: readonly T[], value: T, by: number) => list[Math.min(list.length - 1, Math.max(0, list.indexOf(value) + by))]!;
const clamp01 = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 100) / 100;

/** How each kind of explicit feedback changes the profile (thumbs are only recorded). */
function feedbackPatch(kind: FeedbackRequest["kind"], p: BehaviourPreferences): UpdateBehaviourProfileRequest {
  switch (kind) {
    case "too_long": return { responseLength: step(LENGTHS, p.responseLength, -1) };
    case "too_short": return { responseLength: step(LENGTHS, p.responseLength, 1) };
    case "less_playful": return { humour: clamp01(p.humour - 0.2) };
    case "more_playful": return { humour: clamp01(p.humour + 0.2) };
    case "less_romantic": return { romance: step(ROMANCE, p.romance, -1) };
    case "more_romantic": return { romance: step(ROMANCE, p.romance, 1) };
    default: return {};
  }
}

export function behaviourProfileService(prisma: PrismaClient, cache: Cache = noCache(), clock: () => Date = () => new Date()) {
  async function readDb(userId: string): Promise<BehaviourProfile> {
    const row = await prisma.userBehaviorProfile.findUnique({ where: { userId } });
    if (!row) return { version: 0, preferences: { ...DEFAULT_PREFERENCES }, evidence: {} };
    return {
      version: row.version,
      preferences: readBehaviourPreferences(row.preferences),
      evidence: readEvidence(row.evidence),
    };
  }

  const service = {
    async get(userId: string): Promise<BehaviourProfile> {
      const key = cache.keys.behaviour(userId);
      const hit = await cache.getJson<{ v: number; userId: string; profile: unknown }>(key);
      if (hit && hit.v === BEHAVIOUR_CACHE_VERSION && hit.userId === userId) {
        const cached = BehaviourProfile.safeParse(hit.profile);
        if (cached.success) return cached.data; // a damaged entry counts as a miss
      }
      const profile = await readDb(userId);
      await cache.setJson(key, { v: BEHAVIOUR_CACHE_VERSION, userId, profile }, cache.config.behaviourTtlS);
      return profile;
    },

    /** Applies user-confirmed changes. No-op (same version) when nothing actually changes. */
    async update(userId: string, patch: UpdateBehaviourProfileRequest, source = "user_settings", reason?: string): Promise<BehaviourProfile> {
      const now = clock();
      const result = await prisma.$transaction(async (tx) => {
        const row = await tx.userBehaviorProfile.findUnique({ where: { userId } });
        const current = readBehaviourPreferences(row?.preferences);
        const evidence = readEvidence(row?.evidence);
        const changed = (Object.keys(patch) as Array<keyof BehaviourPreferences>).filter(
          (k) => patch[k] !== undefined && patch[k] !== current[k],
        );
        if (!changed.length) return null;
        const next = { ...current, ...patch } as BehaviourPreferences;
        const version = (row?.version ?? 0) + 1;
        for (const k of changed) {
          evidence[k] = { source, confidence: 1, userConfirmed: true, lastConfirmedAt: now.toISOString() };
        }
        await tx.userBehaviorProfile.upsert({
          where: { userId },
          create: { userId, version, preferences: next, evidence: evidence as Prisma.InputJsonValue },
          update: { version, preferences: next, evidence: evidence as Prisma.InputJsonValue },
        });
        await tx.profileChangeLog.createMany({
          data: changed.map((k) => ({
            userId,
            profileVersion: version,
            field: k,
            oldValue: current[k] as Prisma.InputJsonValue,
            newValue: next[k] as Prisma.InputJsonValue,
            source,
            reason: reason ?? null,
          })),
        });
        return true;
      });
      if (result) await cache.del(cache.keys.behaviour(userId)); // after the durable write
      return result ? readDb(userId) : service.get(userId);
    },

    async feedback(userId: string, req: FeedbackRequest) {
      if (req.messageId) {
        const msg = await prisma.message.findFirst({ where: { id: req.messageId, conversation: { userId } } });
        if (!msg) throw new HttpError(404, "message_not_found", "Message not found");
      }
      const event = await prisma.userFeedbackEvent.create({ data: { userId, messageId: req.messageId ?? null, kind: req.kind } });
      const current = await service.get(userId);
      const patch = feedbackPatch(req.kind, current.preferences);
      const profile = Object.keys(patch).length ? await service.update(userId, patch, "feedback", req.kind) : current;
      return { id: event.id, kind: event.kind, profile };
    },

    changes: (userId: string) =>
      prisma.profileChangeLog.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 50 }).then((rows) =>
        rows.map((r) => ({ version: r.profileVersion, field: r.field, oldValue: r.oldValue, newValue: r.newValue, source: r.source, reason: r.reason, createdAt: r.createdAt.toISOString() })),
      ),
  };
  return service;
}

export type BehaviourProfileService = ReturnType<typeof behaviourProfileService>;
