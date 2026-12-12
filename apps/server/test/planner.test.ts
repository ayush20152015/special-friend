import { describe, expect, it } from "vitest";
import { DEFAULT_QUIET_HOURS, NotificationPrefs, type Preferences } from "@sf/shared";
import { planDue, type PlanInput } from "../src/proactive/planner.js";
import { inRange, localTime, parseHHMM } from "../src/lib/time.js";

const prefs = (over: Partial<Preferences["notifications"]> = {}, rest: Partial<Preferences> = {}): Preferences => ({
  timezone: "Asia/Kolkata",
  notifications: NotificationPrefs.parse(over),
  quietHours: { ...DEFAULT_QUIET_HOURS },
  personalization: false,
  ...rest,
});

/** A UTC instant for a wall-clock time in IST (UTC+5:30). */
const ist = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(Date.parse(`${date}T00:00:00Z`) + ((h! * 60 + m!) - 330) * 60_000);
};

const input = (now: Date, over: Partial<PlanInput> = {}): PlanInput => ({
  userId: "user-1",
  now,
  prefs: prefs(),
  sentToday: new Set(),
  sentCountToday: 0,
  lastUserMessageAt: null,
  lastProactiveAt: null,
  unanswered: 0,
  ...over,
});

describe("time helpers", () => {
  it("computes local date and time in the user's timezone, not the server's", () => {
    const now = new Date("2026-12-12T20:00:00Z");
    expect(localTime(now, "Asia/Kolkata")).toMatchObject({ date: "2026-12-13", hour: 1, minute: 30 });
    expect(localTime(now, "America/New_York")).toMatchObject({ date: "2026-12-12", hour: 15, minute: 0 });
  });

  it("handles ranges that wrap past midnight", () => {
    expect(inRange(parseHHMM("23:45"), parseHHMM("23:30"), parseHHMM("07:30"))).toBe(true);
    expect(inRange(parseHHMM("03:00"), parseHHMM("23:30"), parseHHMM("07:30"))).toBe(true);
    expect(inRange(parseHHMM("07:30"), parseHHMM("23:30"), parseHHMM("07:30"))).toBe(false);
    expect(inRange(parseHHMM("12:00"), parseHHMM("23:30"), parseHHMM("07:30"))).toBe(false);
  });

  it("follows DST changes (London, last Sunday of March)", () => {
    expect(localTime(new Date("2026-03-28T08:30:00Z"), "Europe/London").hour).toBe(8);
    expect(localTime(new Date("2026-03-30T08:30:00Z"), "Europe/London").hour).toBe(9);
  });
});

describe("proactive planner", () => {
  it("plans good morning at the chosen local time, keyed by user, type and local date", () => {
    const job = planDue(input(ist("2026-12-12", "08:30")));
    expect(job).toMatchObject({ type: "good_morning", key: "user-1:good_morning:2026-12-12", localDate: "2026-12-12" });
  });

  it("does nothing before the time, and stops after the window (no 'good morning' at 1pm)", () => {
    expect(planDue(input(ist("2026-12-12", "08:29")))).toBeNull();
    expect(planDue(input(ist("2026-12-12", "11:29")))?.type).toBe("good_morning");
    expect(planDue(input(ist("2026-12-12", "11:30")))).toBeNull();
  });

  it("plans good night in its window", () => {
    expect(planDue(input(ist("2026-12-12", "22:30")))?.type).toBe("good_night");
    expect(planDue(input(ist("2026-12-12", "22:30"), { sentToday: new Set(["good_night"]) }))).toBeNull();
  });

  it("never sends the same type twice on a local date", () => {
    expect(planDue(input(ist("2026-12-12", "09:00"), { sentToday: new Set(["good_morning"]) }))).toBeNull();
  });

  it("respects quiet hours, even over a chosen time", () => {
    const p = prefs({ nightTime: "23:45" });
    expect(planDue(input(ist("2026-12-12", "23:50"), { prefs: p }))).toBeNull();
    expect(planDue(input(ist("2026-12-12", "23:50"), { prefs: { ...p, quietHours: null } }))?.type).toBe("good_night");
  });

  it("uses the user's timezone", () => {
    const london = prefs({}, { timezone: "Europe/London" });
    // 08:30 in London = 14:00 IST
    expect(planDue(input(new Date("2026-12-12T08:30:00Z"), { prefs: london }))?.type).toBe("good_morning");
    expect(planDue(input(ist("2026-12-12", "08:30"), { prefs: london }))).toBeNull(); // 03:00 in London
  });

  it("honours opt-out, per-type off, and the daily cap", () => {
    const t = ist("2026-12-12", "08:30");
    expect(planDue(input(t, { prefs: prefs({ enabled: false }) }))).toBeNull();
    expect(planDue(input(t, { prefs: prefs({ morningTime: null }) }))).toBeNull();
    expect(planDue(input(t, { prefs: prefs({ maxPerDay: 0 }) }))).toBeNull();
    expect(planDue(input(t, { sentCountToday: 3 }))).toBeNull();
  });

  it("never nags: nothing after 2 unanswered messages", () => {
    expect(planDue(input(ist("2026-12-12", "08:30"), { unanswered: 1 }))?.type).toBe("good_morning");
    expect(planDue(input(ist("2026-12-12", "08:30"), { unanswered: 2 }))).toBeNull();
  });

  describe("check-ins", () => {
    const base = (hhmm: string, over: Partial<PlanInput> = {}) => {
      const now = ist("2026-12-12", hhmm);
      return input(now, {
        prefs: prefs({ morningTime: null, nightTime: null }),
        lastUserMessageAt: new Date(now.getTime() - 6 * 3_600_000),
        ...over,
      });
    };
    const fires = (over: Partial<PlanInput> = {}) =>
      ["13:00", "13:30", "14:00", "18:00", "18:30", "19:00"].filter((t) => planDue(base(t, over))?.type === "check_in");

    it("fires in exactly one daily slot (lunch or evening) for recently active users", () => {
      const slots = fires();
      expect(slots.length).toBe(3);
      const lunch = ["13:00", "13:30", "14:00"];
      expect(slots.every((s) => lunch.includes(s)) || slots.every((s) => !lunch.includes(s))).toBe(true);
    });

    it("needs a recently active user: not right after they wrote, not after 3 days of silence", () => {
      const now = ist("2026-12-12", "13:30");
      expect(fires({ lastUserMessageAt: null })).toEqual([]);
      expect(fires({ lastUserMessageAt: new Date(now.getTime() - 3_600_000) })).toEqual([]);
      expect(fires({ lastUserMessageAt: new Date(now.getTime() - 80 * 3_600_000) })).toEqual([]);
    });

    it("is spaced from other app messages and can be turned off", () => {
      const now = ist("2026-12-12", "13:30");
      expect(fires({ lastProactiveAt: new Date(now.getTime() - 3_600_000) })).toEqual([]);
      expect(fires({ prefs: prefs({ morningTime: null, nightTime: null, checkIns: false }) })).toEqual([]);
    });
  });
});
