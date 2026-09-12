import { db, googleAccounts, scheduleEvents } from "@/db";
import { eq } from "drizzle-orm";
import { accessTokenFor, googleConfigured } from "./google";
import { CENTRAL_TZ } from "./dates";

/**
 * Calendar write-side (v0.7) — ATLAS creates, edits, and cancels REAL Google
 * Calendar events using the already-granted read/write calendar scope.
 *
 * - New events land on the chosen account's primary calendar (personal by
 *   default) and get a local schedule_events row immediately, keyed with the
 *   same externalId the sync uses — so the next sync updates it in place
 *   instead of duplicating it.
 * - Edits/cancels work on any event whose calendar the account can write
 *   (own events; shared calendars with write access). Rows synced before
 *   calendar_id existed fall back to the primary calendar.
 * - When no Google account is connected everything still works local-only.
 */

const CAL_API = "https://www.googleapis.com/calendar/v3";

export type EventPatch = {
  title?: string;
  startsAt?: Date;
  endsAt?: Date | null;
  notes?: string;
};

/** Pick the Google account ATLAS writes with. */
export async function writeAccountEmail(
  prefer?: string
): Promise<string | null> {
  if (!googleConfigured()) return null;
  const accts = await db.select().from(googleAccounts).orderBy(googleAccounts.id);
  const connected = accts.filter((a) => a.status === "connected");
  if (connected.length === 0) return null;
  if (prefer) {
    const hit = connected.find(
      (a) => a.label === prefer || a.email === prefer.toLowerCase()
    );
    if (hit) return hit.email;
  }
  return (
    connected.find((a) => a.label === "personal")?.email ?? connected[0].email
  );
}

const RRULE: Record<string, string> = {
  daily: "RRULE:FREQ=DAILY",
  weekly: "RRULE:FREQ=WEEKLY",
  monthly: "RRULE:FREQ=MONTHLY",
};

function gcalBody(opts: {
  title: string;
  startsAt: Date;
  endsAt?: Date | null;
  notes?: string;
  recurrence?: string | null;
}) {
  const end =
    opts.endsAt && !isNaN(opts.endsAt.getTime())
      ? opts.endsAt
      : new Date(opts.startsAt.getTime() + 3600_000); // Google requires an end — default 1h
  return {
    summary: opts.title,
    description: opts.notes || undefined,
    start: { dateTime: opts.startsAt.toISOString(), timeZone: CENTRAL_TZ },
    end: { dateTime: end.toISOString(), timeZone: CENTRAL_TZ },
    ...(opts.recurrence && RRULE[opts.recurrence]
      ? { recurrence: [RRULE[opts.recurrence]] }
      : {}),
  };
}

async function gcal(
  email: string,
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown
): Promise<{ ok: boolean; status: number; data?: Record<string, unknown> }> {
  const token = await accessTokenFor(email);
  const res = await fetch(`${CAL_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (res.status === 204) return { ok: true, status: 204 };
  const data = await res.json().catch(() => undefined);
  return { ok: res.ok, status: res.status, data };
}

export interface WriteResult {
  id: number; // local schedule_events id
  google: boolean; // did it reach Google Calendar?
  note?: string;
}

/** Create an event — in Google Calendar when connected, always locally. */
export async function createCalendarEvent(opts: {
  title: string;
  startsAt: Date;
  endsAt?: Date | null;
  notes?: string;
  recurrence?: string | null;
  account?: string; // "personal" | "work" | email
}): Promise<WriteResult> {
  const email = await writeAccountEmail(opts.account);
  let externalId: string | null = null;
  let calendarId: string | null = null;
  let calendar = "";
  let google = false;
  let note: string | undefined;

  if (email) {
    try {
      const r = await gcal(
        email,
        "POST",
        `/calendars/primary/events`,
        gcalBody(opts)
      );
      if (r.ok && r.data?.id) {
        externalId = `g:${email}:${String(r.data.id)}`;
        calendarId = "primary";
        calendar = email;
        google = true;
      } else {
        note = `Google create failed (${r.status}) — saved locally only`;
      }
    } catch (err) {
      note = `Google create failed (${err instanceof Error ? err.message : "error"}) — saved locally only`;
    }
  } else {
    note = "no Google account connected — saved locally only";
  }

  const [row] = await db
    .insert(scheduleEvents)
    .values({
      title: opts.title.slice(0, 200),
      startsAt: opts.startsAt,
      endsAt: opts.endsAt && !isNaN(opts.endsAt.getTime()) ? opts.endsAt : null,
      notes: (opts.notes ?? "").slice(0, 500),
      recurrence: opts.recurrence ?? null,
      calendar,
      externalId,
      calendarId,
    })
    .returning({ id: scheduleEvents.id });

  return { id: row.id, google, note };
}

function parseExternal(
  externalId: string | null
): { email: string; googleId: string } | null {
  if (!externalId?.startsWith("g:")) return null;
  const rest = externalId.slice(2);
  const sep = rest.indexOf(":");
  if (sep < 1) return null;
  return { email: rest.slice(0, sep), googleId: rest.slice(sep + 1) };
}

/** Update an event locally and (when it came from Google) in Google too. */
export async function updateCalendarEvent(
  localId: number,
  patch: EventPatch
): Promise<WriteResult | { error: string }> {
  const [row] = await db
    .select()
    .from(scheduleEvents)
    .where(eq(scheduleEvents.id, localId))
    .limit(1);
  if (!row) return { error: `no event with id ${localId}` };

  let google = false;
  let note: string | undefined;
  const ext = parseExternal(row.externalId);
  if (ext && googleConfigured()) {
    const gPatch: Record<string, unknown> = {};
    if (patch.title !== undefined) gPatch.summary = patch.title;
    if (patch.notes !== undefined) gPatch.description = patch.notes;
    if (patch.startsAt)
      gPatch.start = {
        dateTime: patch.startsAt.toISOString(),
        timeZone: CENTRAL_TZ,
      };
    if (patch.startsAt || patch.endsAt) {
      const end =
        patch.endsAt ??
        row.endsAt ??
        new Date((patch.startsAt ?? row.startsAt).getTime() + 3600_000);
      gPatch.end = { dateTime: end.toISOString(), timeZone: CENTRAL_TZ };
    }
    try {
      const r = await gcal(
        ext.email,
        "PATCH",
        `/calendars/${encodeURIComponent(row.calendarId ?? "primary")}/events/${encodeURIComponent(ext.googleId)}`,
        gPatch
      );
      if (r.ok) google = true;
      else note = `Google update failed (${r.status}) — local copy updated; the next sync may revert it`;
    } catch (err) {
      note = `Google update failed (${err instanceof Error ? err.message : "error"})`;
    }
  }

  await db
    .update(scheduleEvents)
    .set({
      ...(patch.title !== undefined ? { title: patch.title.slice(0, 200) } : {}),
      ...(patch.startsAt ? { startsAt: patch.startsAt } : {}),
      ...(patch.endsAt !== undefined ? { endsAt: patch.endsAt } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes.slice(0, 500) } : {}),
    })
    .where(eq(scheduleEvents.id, localId));

  return { id: localId, google, note };
}

/** Delete an event locally and (when it came from Google) in Google too. */
export async function deleteCalendarEvent(
  localId: number
): Promise<WriteResult | { error: string }> {
  const [row] = await db
    .select()
    .from(scheduleEvents)
    .where(eq(scheduleEvents.id, localId))
    .limit(1);
  if (!row) return { error: `no event with id ${localId}` };

  let google = false;
  let note: string | undefined;
  const ext = parseExternal(row.externalId);
  if (ext && googleConfigured()) {
    try {
      const r = await gcal(
        ext.email,
        "DELETE",
        `/calendars/${encodeURIComponent(row.calendarId ?? "primary")}/events/${encodeURIComponent(ext.googleId)}`
      );
      if (r.ok || r.status === 404 || r.status === 410) google = true;
      else note = `Google delete failed (${r.status}) — removed locally; the next sync may bring it back`;
    } catch (err) {
      note = `Google delete failed (${err instanceof Error ? err.message : "error"})`;
    }
  }

  await db.delete(scheduleEvents).where(eq(scheduleEvents.id, localId));
  return { id: localId, google, note };
}
