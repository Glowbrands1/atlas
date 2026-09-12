import { NextRequest, NextResponse } from "next/server";
import { db, scheduleEvents } from "@/db";
import { and, gte, isNotNull, lte, or } from "drizzle-orm";
import { createCalendarEvent, deleteCalendarEvent } from "@/lib/calendar-write";
import { guardedGoogleRefresh } from "@/lib/calendar-refresh";
import { calendarKind } from "@/lib/calendar-owner";
import { connectedAccountEmails } from "@/lib/google";

export const maxDuration = 60;

/**
 * Calendar events. GET ?from=ISO&to=ISO · POST create · DELETE ?id=
 * Writes go through the calendar write-side: they land on the Owner's real
 * Google Calendar when an account is connected, and locally regardless.
 */

export async function GET(req: NextRequest) {
  const from = req.nextUrl.searchParams.get("from");
  const to = req.nextUrl.searchParams.get("to");
  const fromD = from ? new Date(from) : new Date(Date.now() - 32 * 86400_000);
  const toD = to ? new Date(to) : new Date(Date.now() + 62 * 86400_000);

  // Non-recurring events inside the window, plus every recurring event that
  // started before the window ends (the client projects occurrences).
  const rows = await db
    .select()
    .from(scheduleEvents)
    .where(
      or(
        and(gte(scheduleEvents.startsAt, fromD), lte(scheduleEvents.startsAt, toD)),
        and(isNotNull(scheduleEvents.recurrence), lte(scheduleEvents.startsAt, toD))
      )
    )
    .orderBy(scheduleEvents.startsAt)
    .limit(500);

  // a.113: tag whose calendar each row is on (own | shared | public).
  const own = await connectedAccountEmails();
  return NextResponse.json({
    events: rows.map((e) => ({ ...e, kind: calendarKind(e, own) })),
  });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object")
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });

  const title = typeof body.title === "string" ? body.title.trim() : "";
  const startsAt = new Date(String(body.startsAt ?? ""));
  if (!title || isNaN(startsAt.getTime()))
    return NextResponse.json(
      { error: "title and valid startsAt required" },
      { status: 400 }
    );

  const endsAt = body.endsAt ? new Date(String(body.endsAt)) : null;
  const recurrence = ["daily", "weekly", "monthly"].includes(String(body.recurrence))
    ? String(body.recurrence)
    : null;

  const result = await createCalendarEvent({
    title,
    startsAt,
    endsAt,
    notes: typeof body.notes === "string" ? body.notes : "",
    recurrence,
  });

  return NextResponse.json({ event: { id: result.id }, google: result.google, note: result.note });
}

export async function DELETE(req: NextRequest) {
  const id = Number(req.nextUrl.searchParams.get("id"));
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const result = await deleteCalendarEvent(id);
  if ("error" in result)
    return NextResponse.json({ error: result.error }, { status: 404 });
  return NextResponse.json({ ok: true, google: result.google, note: result.note });
}

// ── Live reconcile with Google (a.18) ───────────────────
//
// The guard, the shared in-flight promise and the reconcile itself moved to
// src/lib/calendar-refresh.ts in a.71: /api/beat needs the identical thing,
// and a second copy of a throttle is a throttle that will eventually
// disagree with itself.

/**
 * PATCH /api/events - pull Google Calendar into schedule_events NOW, so the
 * app shows edits, moves and cancellations the Owner made in Google instead of
 * waiting for the 6 AM pulse (a.18, their ask). The calendar page calls this
 * when it opens, whenever the tab regains focus, and once a minute while it
 * stays open; it reloads the grid only when changed > 0.
 *
 * ?force=1 skips the 90-second guard for a deliberate manual refresh.
 */
export async function PATCH(req: NextRequest) {
  const force = req.nextUrl.searchParams.get("force") === "1";
  try {
    return NextResponse.json(await guardedGoogleRefresh(force));
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "sync failed" },
      { status: 502 }
    );
  }
}
