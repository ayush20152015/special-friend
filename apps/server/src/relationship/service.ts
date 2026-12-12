import type { PrismaClient, RelationshipState } from "@prisma/client";
import { DEFAULT_TIMEZONE, type RelationshipInfo } from "@sf/shared";
import { CHARACTER_ID } from "../character/profile.js";
import { localTime } from "../lib/time.js";
import type { RelationshipMemory } from "../memory/relationshipMemory.js";
import { applyMessage, explain, resetProgress, slowDown, type ProgressState } from "./engine.js";
import { analyzeMessage, type MessageSignals } from "./signals.js";
import { STAGES, stageConfig } from "./stages.js";

/** Application logic owns relationship state; the LLM only reads it (brief §8). */
export function relationshipService(prisma: PrismaClient, events: RelationshipMemory) {
  const key = (userId: string) => ({ userId_characterId: { userId, characterId: CHARACTER_ID } });

  async function get(userId: string): Promise<RelationshipState> {
    const existing = await prisma.relationshipState.findUnique({ where: key(userId) });
    if (existing) return existing;
    try {
      const created = await prisma.relationshipState.create({ data: { userId, characterId: CHARACTER_ID } });
      await events.record(userId, "first_chat", "Started talking for the first time.");
      return created;
    } catch {
      // Created concurrently.
      return prisma.relationshipState.findUniqueOrThrow({ where: key(userId) });
    }
  }

  async function save(userId: string, s: ProgressState) {
    return prisma.relationshipState.update({ where: key(userId), data: s });
  }

  const info = (s: RelationshipState): RelationshipInfo => ({
    stage: s.stage,
    stageName: stageConfig(s.stage).name,
    totalStages: STAGES.length,
    paused: s.paused,
    explanation: explain(s),
  });

  return {
    get,
    info: async (userId: string) => info(await get(userId)),

    /** Applies a user message; logs any transition with its reason. */
    async onUserMessage(userId: string, text: string, now: Date, timezone = DEFAULT_TIMEZONE): Promise<{ state: RelationshipState; signals: MessageSignals }> {
      const current = await get(userId);
      const signals = analyzeMessage(text);
      const { state, transition } = applyMessage(current, signals, now, localTime(now, timezone).date);
      const saved = await prisma.relationshipState.update({
        where: key(userId),
        data: {
          stage: state.stage,
          trustSignal: state.trustSignal,
          intimacySignal: state.intimacySignal,
          paused: state.paused,
          stageStartedAt: state.stageStartedAt,
          countedToday: state.countedToday,
          countedDay: state.countedDay,
        },
      });
      if (transition) {
        await events.record(userId, transition.kind, transition.reason);
        console.info(`[relationship] ${transition.kind}: stage=${saved.stage}`);
      }
      return { state: saved, signals };
    },

    async slowDown(userId: string, now = new Date()) {
      const s = await get(userId);
      const next = slowDown(s, now);
      const saved = await save(userId, { ...s, ...next });
      await events.record(userId, "stage_down", `User asked to slow down: stage ${s.stage} -> ${saved.stage}.`);
      return info(saved);
    },

    async reset(userId: string, now = new Date()) {
      await get(userId);
      const saved = await save(userId, resetProgress(now));
      await events.record(userId, "reset", "User reset the relationship to stage 1.");
      return info(saved);
    },

    async setPaused(userId: string, paused: boolean) {
      await get(userId);
      const saved = await prisma.relationshipState.update({ where: key(userId), data: { paused } });
      await events.record(userId, paused ? "paused" : "resumed", paused ? "User paused progression." : "User resumed progression.");
      return info(saved);
    },
  };
}

export type RelationshipService = ReturnType<typeof relationshipService>;
