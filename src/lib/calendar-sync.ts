import { db, scheduleEvents, calendarSources } from "@/db";
import { and, eq } from "drizzle-orm";
import { parseIcs } from "./ics";

/**
 * Calendar sync — shared by the manual import API and ATLAS's daily pulse.
 * Saved calendar sources (e.g. The Owner's Google Calendar secret ICS feed)
 * re-sync automatically; duplicate (title, startsAt) pairs are skipped,
 * so syncing is idempotent.
 */

export interface ImportStats {
  parsed: number;
  added: number;
  skipped: number;
}

export async function importIcsText(ics: string): Promise<ImportStats> {
  const parsed = parseIcs(ics);
  const cutoff = new Date(Date.now() - 86400_000); // yesterday onward
  const upcoming = parsed
    .filter((e) => e.recurrence || e.startsAt >= cutoff)
    .slice(0, 200);

  let added = 0;
  let skipped = 0;
  for (const e of upcoming) {
    const [dupe] = await db
      .select({ id: scheduleEvents.id })
      .from(scheduleEvents)
      .where(
        and(eq(scheduleEvents.title, e.title), eq(scheduleEvents.startsAt, e.startsAt))
      )
      .limit(1);
    if (dupe) {
      skipped++;
      continue;
    }
    await db.insert(scheduleEvents).values({
      title: e.title,
      startsAt: e.startsAt,
      endsAt: e.endsAt,
      notes: e.notes,
      recurrence: e.recurrence,
    });
    added++;
  }
  return { parsed: parsed.length, added, skipped };
}

export async function fetchIcs(rawUrl: string): Promise<string> {
  const url = rawUrl.trim().replace(/^webcal:\/\//i, "https://");
  if (!/^https:\/\//i.test(url)) throw new Error("URL must be https or webcal");
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`feed returned ${res.status}`);
  const text = await res.text();
  if (!text.includes("BEGIN:VEVENT"))
    throw new Error("no events found — is this an ICS calendar?");
  return text;
}

export interface SourceSyncResult {
  id: number;
  name: string;
  ok: boolean;
  stats?: ImportStats;
  error?: string;
}

export async function syncSource(id: number): Promise<SourceSyncResult> {
  const [src] = await db
    .select()
    .from(calendarSources)
    .where(eq(calendarSources.id, id))
    .limit(1);
  if (!src) return { id, name: "?", ok: false, error: "source not found" };
  try {
    const ics = await fetchIcs(src.url);
    const stats = await importIcsText(ics);
    await db
      .update(calendarSources)
      .set({ lastSyncedAt: new Date(), lastCount: stats.parsed })
      .where(eq(calendarSources.id, id));
    return { id, name: src.name, ok: true, stats };
  } catch (err) {
    return {
      id,
      name: src.name,
      ok: false,
      error: err instanceof Error ? err.message : "sync failed",
    };
  }
}

/** Re-sync every enabled source. Used by the pulse; never throws. */
export async function syncAllSources(): Promise<SourceSyncResult[]> {
  try {
    const sources = await db
      .select({ id: calendarSources.id })
      .from(calendarSources)
      .where(eq(calendarSources.enabled, true));
    const results: SourceSyncResult[] = [];
    for (const s of sources) results.push(await syncSource(s.id));
    return results;
  } catch (err) {
    console.error("calendar sync failed", err);
    return [];
  }
}
