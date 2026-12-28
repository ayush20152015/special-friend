import { DEFAULT_TIMEZONE } from "@sf/shared";

/** Timezone helpers. All scheduling uses the user's IANA timezone, never the server's. */

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The timezone, or the default when it is missing or unknown (Intl would throw). */
export const safeTimezone = (tz: string | null | undefined): string => (tz && isValidTimezone(tz) ? tz : DEFAULT_TIMEZONE);

export interface LocalTime {
  /** YYYY-MM-DD in the user's timezone */
  date: string;
  hour: number;
  minute: number;
  /** minutes since local midnight */
  minutes: number;
  weekday: string;
}

export function localTime(now: Date, timeZone: string): LocalTime {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: safeTimezone(timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "long",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const hour = Number(get("hour")) % 24;
  const minute = Number(get("minute"));
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour, minute, minutes: hour * 60 + minute, weekday: get("weekday") };
}

/** "08:30" -> 510 */
export function parseHHMM(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h! * 60 + m!;
}

export const formatHHMM = (minutes: number) =>
  `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** Is `minutes` inside [start, end), where the range may wrap past midnight (e.g. 23:30–07:30)? */
export function inRange(minutes: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

/** Simple stable hash for deterministic per-user choices (not security). */
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Lowercase word tokens (Latin letters, digits, Devanagari). */
export function tokenize(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[a-z0-9ऀ-ॿ]+/g) ?? []);
}
