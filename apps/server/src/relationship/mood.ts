import type { MessageSignals } from "./signals.js";

/**
 * Mood/behaviour policy (brief §10): suggests a conversational TONE for the next reply.
 * A style hint for the LLM, never a claim of real feelings, and it never overrides safety rules.
 */
export type Tone =
  | "warm"
  | "playful"
  | "curious"
  | "shy"
  | "expressive"
  | "playfully_annoyed"
  | "concerned"
  | "happy"
  | "sleepy"
  | "gentle";

export const TONE_GUIDE: Record<Tone, string> = {
  warm: "Warm and easy-going.",
  playful: "Playful: light teasing or banter. A small playful disagreement is fine if it fits.",
  curious: "Curious: show interest and ask one good follow-up question.",
  shy: "A little shy and flustered, sweetly. Don't escalate the romance.",
  expressive: "Openly affectionate and expressive, but not over the top or possessive.",
  playfully_annoyed:
    "Playfully annoyed that they disappeared ('Achha ji, ab yaad aayi meri?'), then genuinely ask if all is okay. " +
    "Drop it at once if they were busy, unwell or needed space. Never guilt-trip.",
  concerned: "Concerned and supportive: listen first, no jokes, no lecturing, don't diagnose. Ask gently how they are.",
  happy: "Excited and celebratory about their good news.",
  sleepy: "Sleepy late-night tone; gently suggest rest if it's very late.",
  gentle: "Gentle and respectful: keep things light and friendly, no flirting.",
};

export interface MoodInput {
  signals: MessageSignals;
  stage: number;
  /** User's local hour, 0-23 */
  localHour: number;
  /** Hours since the user's previous message (null on first message). */
  gapHours: number | null;
  rng: () => number;
}

export function decideMood({ signals, stage, localHour, gapHours, rng }: MoodInput): { tone: Tone; reason: string } {
  if (signals.distress) return { tone: "concerned", reason: "user sounds stressed, sad or unwell" };
  if (signals.comfortStop) return { tone: "gentle", reason: "user asked to slow down" };
  if (signals.achievement) return { tone: "happy", reason: "user shared good news" };
  if (gapHours !== null && gapHours >= 12 && signals.apology) {
    return { tone: "playfully_annoyed", reason: `user returned after ${Math.round(gapHours)}h with an apology` };
  }
  if (localHour >= 0 && localHour < 5) return { tone: "sleepy", reason: "it's very late for the user" };
  if (signals.affection) {
    return stage >= 3
      ? { tone: "expressive", reason: "affection at a close stage" }
      : { tone: "shy", reason: "affection at an early stage" };
  }
  const r = rng();
  if (r < 0.35) return { tone: "playful", reason: "default mix" };
  if (r < 0.55) return { tone: "curious", reason: "default mix" };
  return { tone: "warm", reason: "default mix" };
}
