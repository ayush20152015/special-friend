import type { PrismaClient, User } from "@prisma/client";
import { CHARACTER_ID } from "../character/profile.js";
import { localTime } from "../lib/time.js";
import { selectLore, type LoreItem } from "../lore/select.js";
import type { RelationshipMemory } from "../memory/relationshipMemory.js";
import type { UserMemoryService } from "../memory/userMemory.js";
import { decideMood, type Tone } from "../relationship/mood.js";
import type { MessageSignals } from "../relationship/signals.js";
import { analyzeMessage } from "../relationship/signals.js";
import type { RelationshipService } from "../relationship/service.js";
import { stageConfig } from "../relationship/stages.js";
import { buildSystemPrompt } from "./prompt.js";

export interface ContextDeps {
  prisma: PrismaClient;
  memories: UserMemoryService;
  events: RelationshipMemory;
  relationship: RelationshipService;
  rng: () => number;
}

export interface AssembledContext {
  system: string;
  tone: Tone;
  moodReason: string;
  offeredLoreId?: string;
}

/**
 * Pulls each source through its own retrieval path (lore, user memory, relationship memory, state, mood)
 * and assembles the prompt.
 */
export async function assembleContext(
  deps: ContextDeps,
  args: {
    user: User;
    /** The user's latest message; empty for proactive messages. */
    message: string;
    signals?: MessageSignals;
    gapHours: number | null;
    now: Date;
    notes?: string[];
    /** Force a tone (proactive messages). */
    tone?: { tone: Tone; reason: string };
    allowLoreOffer?: boolean;
  },
): Promise<AssembledContext> {
  const { prisma, memories, events, relationship, rng } = deps;
  const { user, message, now } = args;
  const lt = localTime(now, user.timezone);
  const state = await relationship.get(user.id);

  const signals = args.signals ?? analyzeMessage(message);
  const mood = args.tone ?? decideMood({ signals, stage: state.stage, localHour: lt.hour, gapHours: args.gapHours, rng });

  const [userMemories, sharedHistory, loreRows, reveals] = await Promise.all([
    memories.relevant(user.id, message),
    events.recentSummaries(user.id),
    prisma.characterLore.findMany({ where: { characterId: CHARACTER_ID, active: true } }),
    prisma.loreReveal.findMany({ where: { userId: user.id, characterId: CHARACTER_ID }, select: { loreId: true } }),
  ]);

  const lore: LoreItem[] = loreRows.map((r) => ({
    id: r.id,
    text: r.loreText,
    tags: r.topicTags,
    minimumStage: r.minimumStage,
    sensitivity: r.sensitivity,
  }));
  const selection = selectLore({
    lore,
    revealedIds: new Set(reveals.map((r) => r.loreId)),
    stage: state.stage,
    message,
    // Nothing shared yet = fully cooled down.
    turnsSinceLore: state.lastLoreAt ? state.turnsSinceLore : Number.POSITIVE_INFINITY,
    hoursSinceLore: state.lastLoreAt ? (now.getTime() - state.lastLoreAt.getTime()) / 3_600_000 : null,
    rng,
  });
  const offer = args.allowLoreOffer === false ? undefined : selection.offer;

  const system = buildSystemPrompt({
    userDisplayName: user.displayName,
    userLocalTime: `${lt.weekday} ${String(lt.hour).padStart(2, "0")}:${String(lt.minute).padStart(2, "0")}`,
    stage: stageConfig(state.stage),
    tone: mood.tone,
    userMemories,
    sharedHistory,
    loreRecall: selection.recall.map((l) => l.text),
    loreOffer: offer?.text,
    notes: [...(state.paused ? ["The user asked to keep things slow: stay friendly and light, no flirting."] : []), ...(args.notes ?? [])],
  });
  return { system, tone: mood.tone, moodReason: mood.reason, offeredLoreId: offer?.id };
}
