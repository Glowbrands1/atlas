/**
 * Shared date/time formatting - ATLAS renders everything in ONE timezone (CENTRAL_TZ below,
 * America/Chicago by default; a new owner changes that constant and the matching strings) everywhere,
 * so times stay stable even when the Owner's phone travels.
 */

export const CENTRAL_TZ = "America/Chicago";

/** "9:30 AM" in Central time. */
export function fmtTime(iso: string | Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: CENTRAL_TZ,
    hour: "numeric",
    minute: "2-digit",
  }).format(typeof iso === "string" ? new Date(iso) : iso);
}

/** "Thu, Aug 20" in Central time. */
export function fmtDay(iso: string | Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: CENTRAL_TZ,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(typeof iso === "string" ? new Date(iso) : iso);
}

/**
 * "Fri, Aug 21, 2026" in Central time — fmtDay, plus the year.
 *
 * a.62. This exists for exactly one caller shape: the <now> block in the
 * system prompt. fmtDay is right for a calendar chip, where the year is
 * noise and the context is obvious. It is wrong for the one line that tells
 * ATLAS what day it is, because a model with no year in front of it falls back
 * on the year it was trained in.
 *
 * That is not hypothetical. Asked to read a health probe stamped
 * 2026-08-21, she flagged the timestamp as "a year ahead of today" and
 * suggested a skewed clock. The clock was right; her only source for the
 * year was a guess. A fact with a shelf life, stated as if it had none.
 */
export function fmtDayFull(iso: string | Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: CENTRAL_TZ,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(typeof iso === "string" ? new Date(iso) : iso);
}

/** "2026-08-20" — the Central calendar date of a moment. */
export function centralDateStr(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: CENTRAL_TZ }).format(d);
}

/** "sunday" — the Central weekday of a moment, lowercase. */
export function centralWeekday(d: Date): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: CENTRAL_TZ, weekday: "long" })
    .format(d)
    .toLowerCase();
}
