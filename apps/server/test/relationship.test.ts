import { describe, expect, it } from "vitest";
import { applyMessage, explain, resetProgress, slowDown, type ProgressState } from "../src/relationship/engine.js";
import { decideMood } from "../src/relationship/mood.js";
import { analyzeMessage } from "../src/relationship/signals.js";
import { MAX_COUNTED_PER_DAY, STAGES } from "../src/relationship/stages.js";

const DAY = 86_400_000;
const t0 = new Date("2026-12-01T10:00:00Z");
const fresh = (): ProgressState => resetProgress(t0);
const meaningful = analyzeMessage("aaj office mein bahut kaam tha yaar, thak gaya");
const personal = analyzeMessage("honestly I feel my job is not what I wanted");

/** Simulate `perDay` messages on each of `days` days. */
function simulate(s: ProgressState, days: number, perDay: number, signals = personal, start = t0) {
  for (let d = 0; d < days; d++) {
    const now = new Date(start.getTime() + d * DAY);
    const date = now.toISOString().slice(0, 10);
    for (let i = 0; i < perDay; i++) s = applyMessage(s, signals, now, date).state;
  }
  return s;
}

describe("message signals", () => {
  it("detects distress, achievement, affection, apology and comfort requests (English + Hinglish)", () => {
    expect(analyzeMessage("aaj bahut stress hai yaar").distress).toBe(true);
    expect(analyzeMessage("I got the job!!").achievement).toBe(true);
    expect(analyzeMessage("miss you").affection).toBe(true);
    expect(analyzeMessage("sorry busy tha").apology).toBe(true);
    expect(analyzeMessage("can we slow down a bit").comfortStop).toBe(true);
    expect(analyzeMessage("let's be just friends").comfortStop).toBe(true);
    expect(analyzeMessage("ok").meaningful).toBe(false);
  });
});

describe("relationship engine", () => {
  it("starts at stage 1", () => {
    expect(fresh().stage).toBe(1);
  });

  it("can't be unlocked by spamming messages in one day (daily cap, minimum days)", () => {
    const s = simulate(fresh(), 1, 500);
    expect(s.stage).toBe(1);
    expect(s.trustSignal).toBe(MAX_COUNTED_PER_DAY);
  });

  it("short replies don't count", () => {
    expect(simulate(fresh(), 10, 10, analyzeMessage("ok")).trustSignal).toBe(0);
  });

  it("progresses gradually over days of real conversation", () => {
    let s = simulate(fresh(), 2, 10); // day 0-1: 20 trust, but only 1 day elapsed
    expect(s.stage).toBe(1);
    s = simulate(s, 1, 1, personal, new Date(t0.getTime() + 2 * DAY));
    expect(s.stage).toBe(2);
  });

  it("logs a reason for each stage change", () => {
    let s = simulate(fresh(), 2, 10);
    const r = applyMessage(s, personal, new Date(t0.getTime() + 2 * DAY), "2026-12-03");
    expect(r.transition?.kind).toBe("stage_up");
    expect(r.transition?.reason).toMatch(/Moved to stage 2 \(Growing closer\) after 2 days/);
  });

  it("needs personal conversations, not just volume, to deepen", () => {
    const s = simulate(fresh(), 30, 10, meaningful);
    expect(s.stage).toBe(1); // trust plenty, intimacy 0
  });

  it("pauses progression when the user asks to slow down, with a reason", () => {
    const r = applyMessage(fresh(), analyzeMessage("please slow down"), t0, "2026-12-01");
    expect(r.state.paused).toBe(true);
    expect(r.transition?.kind).toBe("comfort_pause");
    const later = simulate(r.state, 40, 10);
    expect(later.stage).toBe(1);
  });

  it("slow down steps back one stage and the stage must be re-earned", () => {
    let s = simulate(fresh(), 30, 10);
    expect(s.stage).toBeGreaterThanOrEqual(3);
    const before = s.stage;
    s = slowDown(s, new Date(t0.getTime() + 31 * DAY));
    expect(s.stage).toBe(before - 1);
    expect(s.trustSignal).toBeLessThanOrEqual(STAGES[before - 2]!.next!.trust);
  });

  it("reset returns to stage 1 with no signals", () => {
    expect(resetProgress(t0)).toMatchObject({ stage: 1, trustSignal: 0, intimacySignal: 0, paused: false });
  });

  it("reaches the last stage only after weeks and stays there", () => {
    const s = simulate(fresh(), 60, 10);
    expect(s.stage).toBe(4);
    expect(explain(s)).toMatch(/last stage/);
  });

  it("explains without counters or streaks", () => {
    const text = explain({ stage: 2, paused: false });
    expect(text).toMatch(/Stage 2 of 4: Growing closer/);
    expect(text).not.toMatch(/\d+ (messages|days|points)/);
  });
});

describe("mood policy", () => {
  const rng = () => 0.9;
  const mood = (text: string, over: Partial<Parameters<typeof decideMood>[0]> = {}) =>
    decideMood({ signals: analyzeMessage(text), stage: 1, localHour: 15, gapHours: 1, rng, ...over });

  it("is concerned when the user is struggling, even late at night or after a gap", () => {
    expect(mood("bahut sad feel ho raha hai", { localHour: 2, gapHours: 30 }).tone).toBe("concerned");
  });

  it("celebrates good news", () => {
    expect(mood("I got the job!").tone).toBe("happy");
  });

  it("is playfully annoyed only when they come back after a long gap with an apology", () => {
    expect(mood("sorry yaar, busy tha", { gapHours: 20 }).tone).toBe("playfully_annoyed");
    expect(mood("sorry yaar, busy tha", { gapHours: 2 }).tone).not.toBe("playfully_annoyed");
  });

  it("is shy about affection early and expressive later", () => {
    expect(mood("miss you", { stage: 1 }).tone).toBe("shy");
    expect(mood("miss you", { stage: 3 }).tone).toBe("expressive");
  });

  it("goes gentle when asked to slow down, and sleepy very late", () => {
    expect(mood("slow down please").tone).toBe("gentle");
    expect(mood("kya kar rahi ho", { localHour: 2 }).tone).toBe("sleepy");
  });

  it("gives a reason for every decision", () => {
    expect(mood("hello there how are you").reason).toBeTruthy();
  });
});
