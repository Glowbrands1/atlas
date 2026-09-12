import { db, scheduleEvents, googleAccounts, memories, scheduledPrompts } from "@/db";
import { and, gte, lt, eq, desc } from "drizzle-orm";
import { calendarKind, SHARED_CALENDAR_RULE, type CalendarKind } from "./calendar-owner";
import { listTodos } from "./todos";
import { fmtDay, fmtDayFull, fmtTime, centralDateStr } from "./dates";
import { OWNER_NAME, OWNER_POSSESSIVE } from "./owner";

/**
 * The weekly digest behind the Sunday brief.
 *
 * The Owner asked for a Sunday-morning brief: their past week and what ATLAS
 * saw, then the week ahead - what's on their calendar and what to expect. The
 * brain writes the prose; this module gathers the FACTS deterministically so
 * the brief cannot invent an event or forget a day. Same discipline as the
 * schedule block in retrieval.ts: the Owner's own calendars are their week,
 * shared calendars are somebody else's and travel with the rule that says so.
 *
 * Two halves. `weeklyDigest()` reads the database; `formatWeeklyDigest()` is
 * pure and tested. The `weekly_digest` tool exposes the text, so the same
 * digest answers "how did my week go?" on any weekday, not only Sunday.
 */

const DAY_MS = 86_400_000;
const WINDOW_DAYS = 7;

export interface DigestEvent {
  title: string;
  startsAt: Date;
  endsAt: Date | null;
  calendar: string;
  kind: CalendarKind;
}

export interface WeeklyDigestData {
  now: Date;
  /** The Owner's own events, previous 7 days. */
  pastEvents: DigestEvent[];
  /** The Owner's own events, next 7 days. */
  nextEvents: DigestEvent[];
  /** Somebody else's (shared) events, next 7 days - clash awareness only. */
  sharedNext: DigestEvent[];
  /** Public calendars (holidays etc.), next 7 days. */
  publicNext: DigestEvent[];
  learned: { content: string; category: string; createdAt: Date }[];
  todosDone: { text: string; doneAt: string }[];
  todosOpen: { text: string }[];
  automationsRan: { name: string; lastRunAt: Date }[];
}

export async function collectWeeklyDigest(now = new Date()): Promise<WeeklyDigestData> {
  const from = new Date(now.getTime() - WINDOW_DAYS * DAY_MS);
  const to = new Date(now.getTime() + WINDOW_DAYS * DAY_MS);

  const [rows, accts, learned, ran, todos] = await Promise.all([
    db
      .select({
        title: scheduleEvents.title,
        startsAt: scheduleEvents.startsAt,
        endsAt: scheduleEvents.endsAt,
        calendar: scheduleEvents.calendar,
        calendarId: scheduleEvents.calendarId,
        accessRole: scheduleEvents.accessRole,
      })
      .from(scheduleEvents)
      .where(and(gte(scheduleEvents.startsAt, from), lt(scheduleEvents.startsAt, to)))
      .orderBy(scheduleEvents.startsAt)
      .limit(400),
    db.select({ email: googleAccounts.email }).from(googleAccounts),
    db
      .select({ content: memories.content, category: memories.category, createdAt: memories.createdAt })
      .from(memories)
      .where(and(eq(memories.active, true), gte(memories.createdAt, from)))
      .orderBy(desc(memories.importance), desc(memories.createdAt))
      .limit(40),
    db
      .select({ name: scheduledPrompts.name, lastRunAt: scheduledPrompts.lastRunAt })
      .from(scheduledPrompts)
      .where(gte(scheduledPrompts.lastRunAt, from)),
    listTodos().catch(() => []),
  ]);

  const own = accts.map((a) => a.email.toLowerCase());
  const events: DigestEvent[] = rows.map((e) => ({
    title: e.title,
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    calendar: e.calendar,
    kind: calendarKind(e, own),
  }));
  const past = events.filter((e) => e.startsAt < now);
  const next = events.filter((e) => e.startsAt >= now);

  return {
    now,
    pastEvents: past.filter((e) => e.kind === "own"),
    nextEvents: next.filter((e) => e.kind === "own"),
    sharedNext: next.filter((e) => e.kind === "shared"),
    publicNext: next.filter((e) => e.kind === "public"),
    learned,
    todosDone: todos
      .filter((t) => t.done && t.doneAt && new Date(t.doneAt) >= from)
      .map((t) => ({ text: t.text, doneAt: t.doneAt as string })),
    todosOpen: todos.filter((t) => !t.done).map((t) => ({ text: t.text })),
    automationsRan: ran
      .filter((r): r is { name: string; lastRunAt: Date } => r.lastRunAt != null)
      .sort((a, b) => a.lastRunAt.getTime() - b.lastRunAt.getTime()),
  };
}

/** An event that starts at Central midnight and runs a day or more is all-day. */
function isAllDay(e: DigestEvent): boolean {
  if (fmtTime(e.startsAt) !== "12:00 AM") return false;
  if (!e.endsAt) return true;
  return e.endsAt.getTime() - e.startsAt.getTime() >= 23 * 3_600_000;
}

function eventLine(e: DigestEvent): string {
  const when = isAllDay(e)
    ? "all day"
    : fmtTime(e.startsAt) + (e.endsAt && !isAllDay(e) ? `–${fmtTime(e.endsAt)}` : "");
  const cal = e.calendar.trim() ? ` (${e.calendar.trim()})` : "";
  return `${when}: ${e.title}${cal}`;
}

/** Group events by Central date, keeping insertion (chronological) order. */
function byDay(events: DigestEvent[]): Map<string, DigestEvent[]> {
  const m = new Map<string, DigestEvent[]>();
  for (const e of events) {
    const k = centralDateStr(e.startsAt);
    const list = m.get(k) ?? [];
    list.push(e);
    m.set(k, list);
  }
  return m;
}

export function formatWeeklyDigest(d: WeeklyDigestData): string {
  const out: string[] = [];
  out.push(
    `WEEKLY DIGEST for ${OWNER_NAME} — built ${fmtDayFull(d.now)}, ${fmtTime(d.now)} (all times Central).`
  );
  out.push(
    `Facts only, gathered from ${OWNER_POSSESSIVE} own calendars, memory, to-do list and automations. Shared calendars are listed separately and are not theirs.`
  );

  // ── Looking back ────────────────────────────────────────────────────────
  out.push("", `PAST 7 DAYS — on their calendar (${d.pastEvents.length} event${d.pastEvents.length === 1 ? "" : "s"})`);
  if (!d.pastEvents.length) out.push("- nothing on their own calendars");
  for (const [, list] of byDay(d.pastEvents)) {
    out.push(`- ${fmtDay(list[0].startsAt)}: ${list.map(eventLine).join("; ")}`);
  }

  out.push("", `PAST 7 DAYS — what ATLAS learned about them (${d.learned.length} new memor${d.learned.length === 1 ? "y" : "ies"})`);
  if (!d.learned.length) out.push("- nothing new was recorded this week");
  for (const m of d.learned) out.push(`- [${m.category}] ${m.content.replace(/\s+/g, " ").trim()}`);

  out.push("", `PAST 7 DAYS — to-dos they completed (${d.todosDone.length})`);
  if (!d.todosDone.length) out.push("- none checked off");
  for (const t of d.todosDone) out.push(`- ${t.text} (${fmtDay(t.doneAt)})`);

  out.push("", `PAST 7 DAYS — automations that ran (${d.automationsRan.length})`);
  if (!d.automationsRan.length) out.push("- none");
  for (const a of d.automationsRan) out.push(`- ${a.name} — last ${fmtDay(a.lastRunAt)}`);

  // ── Looking ahead ───────────────────────────────────────────────────────
  out.push("", "NEXT 7 DAYS — their calendar, day by day");
  const nextByDay = byDay(d.nextEvents);
  for (let i = 0; i < WINDOW_DAYS; i++) {
    const day = new Date(d.now.getTime() + i * DAY_MS);
    const list = nextByDay.get(centralDateStr(day));
    const label = i === 0 ? `${fmtDay(day)} (today)` : fmtDay(day);
    out.push(list?.length ? `- ${label}: ${list.map(eventLine).join("; ")}` : `- ${label}: nothing scheduled`);
  }

  out.push("", `STILL OPEN on their to-do list (${d.todosOpen.length})`);
  if (!d.todosOpen.length) out.push("- list is clear");
  for (const t of d.todosOpen) out.push(`- ${t.text}`);

  if (d.publicNext.length) {
    out.push("", "NEXT 7 DAYS — public calendars (holidays etc.)");
    for (const e of d.publicNext) out.push(`- ${fmtDay(e.startsAt)}: ${e.title}`);
  }

  if (d.sharedNext.length) {
    out.push("", "NEXT 7 DAYS — on SHARED calendars (someone else's, not theirs)");
    out.push(SHARED_CALENDAR_RULE);
    for (const [, list] of byDay(d.sharedNext)) {
      out.push(`- ${fmtDay(list[0].startsAt)}: ${list.map(eventLine).join("; ")}`);
    }
  }

  return out.join("\n");
}

/** The digest as the brain sees it. */
export async function weeklyDigest(now = new Date()): Promise<string> {
  return formatWeeklyDigest(await collectWeeklyDigest(now));
}
