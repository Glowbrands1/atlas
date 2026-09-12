import { OWNER_NAME } from "./owner";

/**
 * a.113 - whose calendar is this?
 *
 * Another household member shares their calendars with the Owner, and names them the way
 * the Owner does: "Work", "School", "Family", "Appointments". The sync recorded
 * each event's calendar by display name only, so their "Work" and the Owner's "Work"
 * were the same string in the same table, and the brain's schedule block did
 * not carry even that. ATLAS read their day out as the Owner's - in chat, by voice and
 * in the morning brief - and could not stop when asked, because no row said
 * whose it was.
 *
 * Google does say: calendarList gives every calendar an accessRole. "owner"
 * is the Owner's own; "writer", "reader" and "freeBusyReader" are calendars
 * somebody shared WITH them. The sync now stores it, and this module is the
 * one place that turns it into a verdict, so the brain, the Today page, the
 * calendar page and the edit/cancel matcher cannot disagree.
 *
 * Pure: no database, no env beyond the Owner's name. Safe on the client.
 */

export type CalendarKind = "own" | "shared" | "public";

export interface CalendarRef {
  calendarId?: string | null;
  accessRole?: string | null;
}

/**
 * Google's public feeds - holidays, sports schedules, phases of the moon.
 * Nobody's commitments, so neither "their" nor "somebody else's". Their ids
 * carry a "#" or live under group.v.calendar.google.com.
 */
export function isPublicCalendarId(id: string | null | undefined): boolean {
  if (!id) return false;
  return id.includes("#") || /@group\.v\.calendar\.google\.com$/i.test(id);
}

/**
 * The verdict. `ownEmails` are the connected Google accounts' addresses: a
 * primary calendar's id IS its address, so when the Owner's work account sees
 * their personal calendar as "shared", the address says it is still theirs.
 *
 * An unknown role (null / "") is read as the Owner's on purpose. It means a
 * row synced before access_role existed, or one added by hand or by ATLAS -
 * exactly what every row was until a.113, and none of those were anybody
 * else's. The next Google sync fills the column in; nothing has to be
 * re-imported.
 */
export function calendarKind(
  ref: CalendarRef,
  ownEmails: readonly string[] = []
): CalendarKind {
  const id = (ref.calendarId ?? "").trim().toLowerCase();
  if (isPublicCalendarId(id)) return "public";
  const role = (ref.accessRole ?? "").trim().toLowerCase();
  if (!role || role === "owner") return "own";
  if (id && ownEmails.some((e) => e.trim().toLowerCase() === id)) return "own";
  return "shared";
}

/** The tag the brain sees after a shared or public event. Empty for the Owner's own. */
export function eventOwnerTag(kind: CalendarKind, calendar: string): string {
  const name = calendar.trim();
  if (kind === "shared")
    return ` [SHARED calendar${name ? ` "${name}"` : ""} — someone else's event, not ${OWNER_NAME}'s]`;
  if (kind === "public") return ` [public calendar${name ? ` "${name}"` : ""}]`;
  return "";
}

/**
 * Rendered once above the schedule whenever a shared event is present, so the
 * rule travels with the data - the voice bridge builds its own system prompt
 * and would otherwise never see it.
 */
export const SHARED_CALENDAR_RULE =
  `Lines marked SHARED are events on a calendar that someone else shares with ${OWNER_NAME} ` +
  `(a partner, family, a friend). They are NOT ${OWNER_NAME}'s commitments: never present them as ` +
  `their plans, never count them in their day or their morning brief as things they are doing, and never ` +
  `edit or cancel one unless they name that exact event. Mention one only as that person's - by ` +
  `name if they have told you whose calendar it is, otherwise "on the shared X calendar" - and only ` +
  `when it is useful to them: a clash with their own plans, or when they ask about it.`;
