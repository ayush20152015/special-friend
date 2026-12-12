import { MAX_COUNTED_PER_DAY, SIGNAL_CAP, STAGES, stageConfig } from "./stages.js";
import type { MessageSignals } from "./signals.js";

/** The parts of relationship_states the pure engine reads and writes. */
export interface ProgressState {
  stage: number;
  trustSignal: number;
  intimacySignal: number;
  paused: boolean;
  stageStartedAt: Date;
  countedToday: number;
  countedDay: string | null;
}

export interface Transition {
  kind: "stage_up" | "comfort_pause";
  reason: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Applies one user message to the state. Pure: returns the new state and any transition with a
 * human-readable reason (logged as a relationship event).
 */
export function applyMessage(
  state: ProgressState,
  signals: MessageSignals,
  now: Date,
  localDate: string,
): { state: ProgressState; transition?: Transition } {
  const s: ProgressState = { ...state };
  if (s.countedDay !== localDate) {
    s.countedDay = localDate;
    s.countedToday = 0;
  }

  if (signals.comfortStop && !s.paused) {
    s.paused = true;
    return { state: s, transition: { kind: "comfort_pause", reason: "User asked to slow down; progression paused." } };
  }

  if (signals.meaningful && s.countedToday < MAX_COUNTED_PER_DAY) {
    s.countedToday++;
    s.trustSignal = Math.min(SIGNAL_CAP, s.trustSignal + 1);
    if (signals.disclosure || signals.affection || signals.distress) {
      s.intimacySignal = Math.min(SIGNAL_CAP, s.intimacySignal + 1);
    }
  }

  const cfg = stageConfig(s.stage);
  if (!s.paused && cfg.next) {
    const days = (now.getTime() - s.stageStartedAt.getTime()) / DAY_MS;
    if (s.trustSignal >= cfg.next.trust && s.intimacySignal >= cfg.next.intimacy && days >= cfg.next.minDays) {
      s.stage = cfg.stage + 1;
      s.stageStartedAt = now;
      return {
        state: s,
        transition: {
          kind: "stage_up",
          reason:
            `Moved to stage ${s.stage} (${stageConfig(s.stage).name}) after ${Math.floor(days)} days and ` +
            `${s.trustSignal} meaningful conversations (${s.intimacySignal} personal).`,
        },
      };
    }
  }
  return { state: s };
}

/** "Slow down": one stage back; signals drop to that stage's entry level so it must be re-earned. */
export function slowDown(state: ProgressState, now: Date): ProgressState {
  const stage = Math.max(1, state.stage - 1);
  const entry = stage === 1 ? { trust: 0, intimacy: 0 } : STAGES[stage - 2]!.next!;
  return {
    ...state,
    stage,
    trustSignal: Math.min(state.trustSignal, entry.trust),
    intimacySignal: Math.min(state.intimacySignal, entry.intimacy),
    stageStartedAt: now,
  };
}

export function resetProgress(now: Date): ProgressState {
  return { stage: 1, trustSignal: 0, intimacySignal: 0, paused: false, stageStartedAt: now, countedToday: 0, countedDay: null };
}

/** User-facing explanation. Deliberately shows no counters or streaks (no gamification). */
export function explain(state: Pick<ProgressState, "stage" | "paused">): string {
  const cfg = stageConfig(state.stage);
  const base = `Stage ${cfg.stage} of ${STAGES.length}: ${cfg.name}.`;
  if (state.paused) return `${base} Progress is paused, so things stay as they are until you resume.`;
  if (!cfg.next) return `${base} This is the last stage.`;
  return `${base} It moves forward slowly through real conversations over days, never just by message count. You can slow down, pause or reset anytime.`;
}
