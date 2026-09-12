/**
 * a.67 - the timings behind "ATLAS keeps herself in step with Google Calendar",
 * in one place, because for two months they lived in three.
 *
 * The bug the Owner reported was "it does not update unless I ask". The auto-sync
 * they were promised in a.18 was real and it worked - it just ran on the
 * CALENDAR PAGE and nowhere else. Every other surface, including the chat
 * where they actually ask about their day, had no heartbeat at all, so ATLAS
 * answered from whatever the calendar page last wrote or from the 6 AM
 * pulse. From the outside that is indistinguishable from "it never syncs".
 *
 * a.67 lifts the heartbeat into the shell so it runs on every hub page. This
 * module is what both ends agree on, so the client cannot start ticking
 * faster than the server is willing to act.
 *
 * Why not simply run the cron more often: **Vercel Hobby caps cron jobs at
 * once per day**, and an expression that would run more often is rejected at
 * deploy time, not at runtime. The pulse is already at that ceiling. Until
 * the plan changes or something outside pings in, the only honest way to
 * stay current is to sync while the Owner has the app open.
 */

/**
 * The server will do at most one real Google round-trip per this window,
 * however many callers ask. Read by the PATCH handler in /api/events.
 */
export const SYNC_MIN_GAP_MS = 90_000;

/**
 * How often an open tab offers to sync. Deliberately SHORTER than the gap
 * above: roughly two in three ticks are answered "skipped" without touching
 * Google, and the third arrives promptly once the window opens. Ticking at
 * exactly the gap would drift and mean a change could sit unseen for nearly
 * twice as long.
 */
export const HEARTBEAT_MS = 60_000;

/** Nothing runs in a hidden tab; a background tab is not somebody looking. */
export function shouldOfferSync(visibility: string, stopped: boolean): boolean {
  return !stopped && visibility === "visible";
}

/**
 * Whether the server should actually reach Google, or answer from what it
 * already has. Exported so the guard can be tested with a clock instead of
 * by waiting ninety seconds.
 */
export function isWithinGap(
  lastSyncAtMs: number,
  nowMs: number,
  gapMs: number = SYNC_MIN_GAP_MS
): boolean {
  // A never-synced account (0) must never look "recent", or the very first
  // sync would be skipped and nothing would ever populate.
  if (!lastSyncAtMs) return false;
  return nowMs - lastSyncAtMs < gapMs;
}
