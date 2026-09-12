import { centralDateStr, centralWeekday } from "./dates";

/**
 * When is a scheduled prompt due? Lifted out of the pulse route so it can be
 * tested, and extended for the Sunday brief: a cadence that names a weekday
 * ("every Sunday", "weekly on Fri") is due only on that Central weekday, and
 * at most once that day. Hobby has no weekly cron, so the daily pulse asks
 * this question every morning and the weekday does the pinning.
 *
 * Everything else is unchanged from a.95: "week" → once every 6.5+ days,
 * "month" → 27+ days, otherwise daily (once per Central calendar date).
 */

const WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

/**
 * The weekday a cadence names, or null. Accepts the full name or the 3-letter
 * form as a whole word, so "monthly" is not Monday and "sunrise" is not Sunday.
 */
export function cadenceWeekday(cadence: string): string | null {
  const c = cadence.toLowerCase();
  for (const day of WEEKDAYS) {
    const re = new RegExp(`\\b${day.slice(0, 3)}(?:${day.slice(3)})?\\b`);
    if (re.test(c)) return day;
  }
  return null;
}

const DAY_MS = 86_400_000;

/**
 * Has a standing automation gone quiet? Dave's question, made cadence-aware:
 * an "every Sunday" prompt is idle six days a week by design, not stale.
 * Daily → 48h. Weekly or a named weekday → 8 days. Monthly → 32 days. A row
 * that has never run is judged from when it was created, so a brief seeded on
 * a Monday is not "overdue" until its first Sunday has actually been missed.
 */
export function automationOverdue(
  cadence: string,
  lastRunAt: Date | null,
  createdAt: Date | null,
  now: Date
): boolean {
  const c = cadence.toLowerCase();
  const limitMs =
    cadenceWeekday(c) || c.includes("week")
      ? 8 * DAY_MS
      : c.includes("month")
        ? 32 * DAY_MS
        : 48 * 3_600_000;
  const ref = lastRunAt ?? createdAt;
  if (!ref) return true;
  return now.getTime() - ref.getTime() > limitMs;
}

export function isDue(cadence: string, lastRunAt: Date | null, now: Date): boolean {
  const day = cadenceWeekday(cadence);
  if (day) {
    if (centralWeekday(now) !== day) return false;
    return !lastRunAt || centralDateStr(lastRunAt) !== centralDateStr(now);
  }
  if (!lastRunAt) return true;
  const c = cadence.toLowerCase();
  const ageMs = now.getTime() - lastRunAt.getTime();
  if (c.includes("week")) return ageMs > 6.5 * 86400_000;
  if (c.includes("month")) return ageMs > 27 * 86400_000;
  // daily (default): due when the Central calendar date has changed
  return centralDateStr(lastRunAt) !== centralDateStr(now);
}
