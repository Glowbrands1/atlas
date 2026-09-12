import { db, googleAccounts } from "@/db";
import { syncAllGoogleAccounts } from "@/lib/google";
import { SYNC_MIN_GAP_MS, isWithinGap } from "@/lib/calendarheartbeat";

/**
 * a.71 - the guarded Google reconcile, in ONE place.
 *
 * This was the body of PATCH /api/events (a.18). It moved here because
 * /api/beat needs exactly the same thing, and a second copy of a throttle is
 * a throttle that will eventually disagree with itself - the same failure the
 * a.67 comment/code split and the a.68 price table both cost a session to
 * find. One definition, two callers.
 */

export interface RefreshSummary {
  ok: boolean;
  accounts: number;
  events: number;
  added: number;
  updated: number;
  removed: number;
  changed: number;
  errors: string[];
  at: string;
  skipped?: boolean;
}

export const MIN_GAP_MS = SYNC_MIN_GAP_MS;

let inFlight: Promise<RefreshSummary> | null = null;

/**
 * Newest successful Google sync across accounts, in epoch ms (0 = never).
 * Read from the database rather than module state on purpose: the guard has
 * to hold across serverless instances, and an in-memory one does not - the
 * second call of a pair lands on a cold instance and re-syncs regardless
 * (measured, a.18).
 */
async function lastGoogleSyncAt(): Promise<number> {
  try {
    const rows = await db
      .select({ at: googleAccounts.lastSyncedAt })
      .from(googleAccounts);
    let newest = 0;
    for (const r of rows) {
      const t = r.at ? new Date(r.at).getTime() : 0;
      if (t > newest) newest = t;
    }
    return newest;
  } catch {
    return 0; // never let the guard block the sync it is guarding
  }
}

async function reconcile(): Promise<RefreshSummary> {
  const results = await syncAllGoogleAccounts();
  const summary: RefreshSummary = {
    ok: results.every((r) => r.ok),
    accounts: results.length,
    events: results.reduce((n, r) => n + r.events, 0),
    added: results.reduce((n, r) => n + r.added, 0),
    updated: results.reduce((n, r) => n + r.updated, 0),
    removed: results.reduce((n, r) => n + r.removed, 0),
    changed: 0,
    errors: results
      .filter((r) => r.error)
      .map((r) => r.account + ": " + String(r.error)),
    at: new Date().toISOString(),
  };
  summary.changed = summary.added + summary.updated + summary.removed;
  return summary;
}

/**
 * One Google round-trip per MIN_GAP_MS (90s) for everyone, and concurrent
 * callers share one in-flight sync rather than stacking. force skips the
 * guard for a deliberate manual refresh. Throws only if the sync itself
 * throws; a per-account failure comes back as ok:false with errors.
 */
export async function guardedGoogleRefresh(
  force = false
): Promise<RefreshSummary> {
  if (!force) {
    const newest = await lastGoogleSyncAt();
    if (isWithinGap(newest, Date.now(), MIN_GAP_MS))
      return {
        ok: true,
        accounts: 0,
        events: 0,
        added: 0,
        updated: 0,
        removed: 0,
        changed: 0,
        errors: [],
        skipped: true,
        at: new Date(newest).toISOString(),
      };
  }
  if (!inFlight)
    inFlight = reconcile().finally(() => {
      inFlight = null;
    });
  return inFlight;
}
