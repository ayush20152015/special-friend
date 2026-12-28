import type { PrismaClient, User } from "@prisma/client";
import { CHARACTER_ID } from "../character/profile.js";
import { vectorStore } from "../embeddings/store.js";
import { localTime, safeTimezone } from "../lib/time.js";
import { selectLore, type LoreItem } from "../lore/select.js";
import type { RelationshipMemory } from "../memory/relationshipMemory.js";
import type { RetrievedMemory, UserMemoryService } from "../memory/userMemory.js";
import { decideMood, type Tone } from "../relationship/mood.js";
import type { MessageSignals } from "../relationship/signals.js";
import { analyzeMessage } from "../relationship/signals.js";
import type { RelationshipService } from "../relationship/service.js";
import { stageConfig } from "../relationship/stages.js";
import { buildSystemPrompt } from "./prompt.js";
import type { BehaviourSignals } from "@sf/shared";
import { predictSafely, type BehaviourController } from "../behaviour/controller.js";
import { applyPolicy } from "../behaviour/policy.js";
import { behaviourSection, profileNotes } from "../behaviour/prompt.js";
import { DEFAULT_PREFERENCES, type BehaviourProfileService } from "../behaviour/profile.js";
import { detectSafety } from "../behaviour/rules.js";

export interface ContextDeps {
  prisma: PrismaClient;
  memories: UserMemoryService;
  events: RelationshipMemory;
  relationship: RelationshipService;
  rng: () => number;
  /** Behaviour Controller; without it no behaviour section is added. */
  behaviour?: BehaviourController;
  profiles?: BehaviourProfileService;
}

export interface BehaviourOutcome {
  controller: string;
  signals: BehaviourSignals;
  applied: string[];
  profileVersion: number;
}

export interface AssembledContext {
  system: string;
  tone: Tone;
  moodReason: string;
  offeredLoreId?: string;
  /** What retrieval returned (for logging counts and tests; never logged as text). */
  retrieved: { memories: RetrievedMemory[]; loreRecall: string[]; semanticLore: number };
  behaviour?: BehaviourOutcome;
}

/** Tone that the policy's outcome requires, if any (overrides the mood engine). */
function policyTone(s: BehaviourSignals, applied: string[]): Tone | null {
  if (applied.includes("crisis")) return "concerned";
  if (applied.includes("requested_space")) return "gentle";
  if (applied.includes("distress")) return "concerned";
  if (s.response_intent === "comfort" || s.response_intent === "emotional_support") return "concerned";
  if (s.response_intent === "apologize") return "gentle";
  if (s.response_intent === "celebration") return "happy";
  if (s.response_intent === "playful_banter") return "playful";
  return null;
}

const SOURCE_LABEL: Record<string, string> = {
  chat: "you told me",
  telegram_command: "you told me",
  web: "you saved it in settings",
  suggestion: "you confirmed it",
};

/** Provenance line for a retrieved memory, with dates in the user's timezone. */
export function provenance(m: RetrievedMemory, timeZone: string): string {
  const fmt = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: safeTimezone(timeZone), day: "numeric", month: "short", year: "numeric" }).format(d);
  const said = `${SOURCE_LABEL[m.source] ?? "saved"} on ${fmt(m.createdAt)}`;
  const corrected = m.version > 1 && m.lastConfirmedAt ? `; corrected on ${fmt(m.lastConfirmedAt)}` : "";
  return `${said}${corrected}`;
}

/** One query embedding per turn, shared by memory and lore retrieval. Best effort. */
async function embedQuery(deps: ContextDeps, query: string): Promise<number[] | null> {
  const e = deps.memories.embedder;
  if (!e || !query.trim()) return null;
  try {
    return (await e.embed([query], "query"))[0] ?? null;
  } catch (err) {
    console.warn("[retrieval] query embedding failed:", (err as Error).message);
    return null;
  }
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
    /** Text to retrieve memories for when `message` is empty (e.g. recent turns for proactive messages). */
    retrievalQuery?: string;
    /** Recent turns (oldest first) for the Behaviour Controller. */
    context?: Array<{ role: "user" | "assistant"; content: string }>;
  },
): Promise<AssembledContext> {
  const { prisma, memories, events, relationship, rng } = deps;
  const { user, message, now } = args;
  const lt = localTime(now, user.timezone);
  const state = await relationship.get(user.id);

  const signals = args.signals ?? analyzeMessage(message);
  let mood = args.tone ?? decideMood({ signals, stage: state.stage, localHour: lt.hour, gapHours: args.gapHours, rng });

  const profile = deps.profiles ? await deps.profiles.get(user.id) : { version: 0, preferences: DEFAULT_PREFERENCES };
  let behaviour: BehaviourOutcome | undefined;
  let behaviourText: string | undefined;
  if (deps.behaviour && message.trim() && !args.tone) {
    const { controller, signals: predicted } = await predictSafely(deps.behaviour, { message, context: args.context ?? [{ role: "user", content: message }], stage: state.stage });
    const policy = applyPolicy({
      signals: predicted,
      safety: detectSafety(message),
      stage: state.stage,
      paused: state.paused,
      preferences: profile.preferences,
    });
    behaviour = { controller, signals: policy.signals, applied: policy.applied, profileVersion: profile.version };
    behaviourText = behaviourSection(policy.signals, policy.constraints);
    const forced = policyTone(policy.signals, policy.applied);
    if (forced) mood = { tone: forced, reason: `behaviour policy: ${policy.signals.response_intent}` };
  }

  const query = message.trim() ? message : (args.retrievalQuery ?? "");
  const queryVector = await embedQuery(deps, query);
  const embedder = memories.embedder;

  const [userMemories, sharedHistory, loreRows, reveals, loreHits] = await Promise.all([
    memories.relevant(user.id, query, queryVector),
    events.recentSummaries(user.id),
    prisma.characterLore.findMany({ where: { characterId: CHARACTER_ID, active: true } }),
    prisma.loreReveal.findMany({ where: { userId: user.id, characterId: CHARACTER_ID }, select: { loreId: true } }),
    embedder && queryVector && message.trim()
      ? vectorStore(prisma)
          .searchLore(CHARACTER_ID, queryVector, embedder.model, 5)
          .catch(() => [])
      : Promise.resolve([]),
  ]);
  const semanticMatches = new Map(
    loreHits.filter((h) => embedder && h.similarity >= embedder.minSimilarity.lore).map((h) => [h.id, h.similarity] as const),
  );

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
    semanticMatches,
  });
  const offer = args.allowLoreOffer === false ? undefined : selection.offer;

  const system = buildSystemPrompt({
    userDisplayName: user.displayName,
    userLocalTime: `${lt.weekday} ${String(lt.hour).padStart(2, "0")}:${String(lt.minute).padStart(2, "0")}`,
    stage: stageConfig(state.stage),
    tone: mood.tone,
    userMemories: userMemories.map((m) => ({ text: m.text, provenance: provenance(m, user.timezone) })),
    sharedHistory,
    loreRecall: selection.recall.map((l) => l.text),
    loreOffer: offer?.text,
    notes: [
      ...(state.paused ? ["The user asked to keep things slow: stay friendly and light, no flirting."] : []),
      ...profileNotes(profile.preferences),
      ...(args.notes ?? []),
    ],
    behaviour: behaviourText,
  });
  return {
    system,
    tone: mood.tone,
    moodReason: mood.reason,
    offeredLoreId: offer?.id,
    retrieved: { memories: userMemories, loreRecall: selection.recall.map((l) => l.id), semanticLore: semanticMatches.size },
    behaviour,
  };
}
