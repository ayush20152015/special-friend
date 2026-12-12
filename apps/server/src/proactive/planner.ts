import type { Preferences } from "@sf/shared";
import { hashString, inRange, localTime, parseHHMM } from "../lib/time.js";

/**
 * Decides which app-initiated message (if any) is due for one user right now. Pure and deterministic.
 * Rules (brief §7):
 *  - user's own timezone; quiet hours; master switch; per-day cap
 *  - greetings fire inside a window after the chosen time (catches up if the server was asleep, but never
 *    sends a "good morning" in the afternoon)
 *  - check-ins are rare, context-aware and only for recently active users
 *  - never nag: after 2 unanswered app messages, nothing more until the user writes again
 *  - one message per tick
 */
export type ProactiveType = "good_morning" | "good_night" | "check_in";

export const MORNING_WINDOW_MIN = 180;
export const NIGHT_WINDOW_MIN = 120;
export const MAX_UNANSWERED = 2;
const CHECKIN_SLOTS = [
  { start: 13 * 60, end: 14 * 60 + 30, label: "lunch" },
  { start: 18 * 60, end: 19 * 60 + 30, label: "evening" },
] as const;

export interface PlanInput {
  userId: string;
  now: Date;
  prefs: Preferences;
  /** Types already sent (or in flight) on the user's current local date. */
  sentToday: Set<ProactiveType>;
  sentCountToday: number;
  lastUserMessageAt: Date | null;
  lastProactiveAt: Date | null;
  /** App messages sent since the user's last message. */
  unanswered: number;
}

export interface PlannedJob {
  type: ProactiveType;
  /** Idempotency key: one per user, type and local date. */
  key: string;
  localDate: string;
  reason: string;
  slot?: "lunch" | "evening";
}

const HOUR = 3_600_000;

export function planDue(input: PlanInput): PlannedJob | null {
  const { prefs, now } = input;
  const n = prefs.notifications;
  if (!n.enabled) return null;
  if (input.unanswered >= MAX_UNANSWERED) return null;
  if (input.sentCountToday >= n.maxPerDay) return null;

  const lt = localTime(now, prefs.timezone);
  if (prefs.quietHours && inRange(lt.minutes, parseHHMM(prefs.quietHours.start), parseHHMM(prefs.quietHours.end))) {
    return null;
  }
  const job = (type: ProactiveType, reason: string, slot?: "lunch" | "evening"): PlannedJob => ({
    type,
    key: `${input.userId}:${type}:${lt.date}`,
    localDate: lt.date,
    reason,
    slot,
  });

  if (n.morningTime && !input.sentToday.has("good_morning")) {
    const t = parseHHMM(n.morningTime);
    if (inRange(lt.minutes, t, t + MORNING_WINDOW_MIN)) return job("good_morning", `morning time ${n.morningTime}`);
  }
  if (n.nightTime && !input.sentToday.has("good_night")) {
    const t = parseHHMM(n.nightTime);
    if (inRange(lt.minutes, t, (t + NIGHT_WINDOW_MIN) % 1440)) return job("good_night", `night time ${n.nightTime}`);
  }
  if (n.checkIns && !input.sentToday.has("check_in") && input.lastUserMessageAt) {
    const since = now.getTime() - input.lastUserMessageAt.getTime();
    const recentlyActive = since >= 4 * HOUR && since <= 72 * HOUR;
    const spaced = !input.lastProactiveAt || now.getTime() - input.lastProactiveAt.getTime() >= 3 * HOUR;
    const slot = CHECKIN_SLOTS[hashString(`${input.userId}:${lt.date}`) % CHECKIN_SLOTS.length]!;
    if (recentlyActive && spaced && inRange(lt.minutes, slot.start, slot.end)) {
      return job("check_in", `${slot.label} check-in; last message ${Math.round(since / HOUR)}h ago`, slot.label);
    }
  }
  return null;
}
