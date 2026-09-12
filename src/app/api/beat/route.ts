import { NextRequest, NextResponse, after } from "next/server";
import { APP_VERSION } from "@/lib/version";
import { guardedGoogleRefresh } from "@/lib/calendar-refresh";
import { runUptimeChecks } from "@/lib/uptime";
import { catchupWindowOpen } from "@/lib/projcheck";
import { AttemptLimiter } from "@/lib/ratelimit";
import { clientIp } from "@/lib/auth";

/**
 * s06 - a per-IP budget for the one unauthenticated endpoint that does real
 * work. /api/beat triggers a Google reconcile, three site probes and DB
 * writes; the s06 audit showed a single source can fire it in a tight loop and
 * (across cold instances) slip past the 90s/4-min DB-time guards to amplify
 * anonymous requests into outbound calls and cost. A real monitor pings once
 * every few minutes and never comes near this ceiling; a flood hits it fast.
 * Same limiter and same unforgeable IP key as login and the CSP sink. Like
 * those, it is per-instance - a first line, with the DB-time guards behind it.
 */
export const BEAT_PER_MINUTE = 120;
const beatLimiter = new AttemptLimiter(60_000, BEAT_PER_MINUTE);

// 60 until a.112; the response is still out in the same few seconds, but
// the nightly catch-up below needs the instance alive after it.
export const maxDuration = 300;

/**
 * a.71 - GET /api/beat. The one endpoint an external pinger should hit.
 *
 * WHY THIS EXISTS AND NOT /api/pulse. The queue has said for two sessions
 * that an external monitor solves both the uptime problem and the calendar
 * problem, and named /api/pulse as the target. Reading the running code says
 * otherwise, twice over:
 *
 *  1. /api/pulse is NOT public. proxy.ts admits it only with the CRON_SECRET
 *     bearer, so an anonymous monitor gets a 401, reports ATLAS as DOWN for
 *     ever, and syncs nothing at all.
 *  2. If it were public, a five-minute ping would be worse than useless. The
 *     daily prompts are due-gated on the CENTRAL CALENDAR DATE, so the first
 *     ping after midnight would fire the morning brief - and text it to the Owner -
 *     at 00:05 instead of 06:00. It would also run an unthrottled Google sync
 *     288 times a day.
 *
 * So the pinger gets its own door: public, cheap, and side-effect-free apart
 * from the calendar reconcile, which carries the same 90-second guard the
 * calendar page has used since a.18 (one Google round-trip per 90s for every
 * caller in the world, shared).
 *
 * It answers 200 even when Google is broken, on purpose. A monitor exists to
 * say whether ATLAS is up. Returning 5xx because someone else's API is having
 * a bad afternoon trains the Owner to ignore the alert that matters. The calendar
 * result rides along in the body for anyone who wants to look.
 */
export async function GET(req?: NextRequest) {
  // req is undefined only in unit tests (which call GET() directly); Next
  // always passes the request. Rate-limit real callers; skip in tests.
  if (req) {
    const ip = clientIp(req.headers);
    const nowMs = Date.now();
    if (beatLimiter.blocked(ip, nowMs))
      return NextResponse.json({ ok: true, throttled: true }, { status: 429 });
    beatLimiter.fail(ip, nowMs);
  }
  const t0 = Date.now();
  let calendar: {
    ok: boolean;
    skipped: boolean;
    changed: number;
    at: string;
    error?: string;
  };
  try {
    const s = await guardedGoogleRefresh();
    calendar = {
      ok: s.ok,
      skipped: s.skipped === true,
      changed: s.changed,
      at: s.at,
    };
  } catch (err) {
    // /api/beat is PUBLIC (no auth) — it must not echo upstream error text
    // (e.g. Google's message) to anonymous callers. Log the detail server-side;
    // return a generic marker.
    console.warn("beat: calendar sync failed", err instanceof Error ? err.message : err);
    calendar = {
      ok: false,
      skipped: false,
      changed: 0,
      at: new Date().toISOString(),
      error: "sync failed",
    };
  }
  // a.78 - the same heartbeat drives the uptime monitor (src/lib/uptime.ts).
  // Guarded to one round per MIN_GAP_MS, read from the database. It can
  // never fail the beat, and it adds NOTHING to the body: the a.73 test
  // pins this response to five fields an anonymous caller may see, and
  // which of the Owner's sites is down is for /status, behind the session.
  try {
    await runUptimeChecks();
  } catch (err) {
    console.warn("beat: uptime round failed", err instanceof Error ? err.message : err);
  }
  // a.112 - the nightly project pass's fallback slot. The pulse's first
  // live morning proved it cannot promise the pass any clock (its 300 s
  // died inside the scheduled prompts), so the pass belongs to whichever
  // caller claims the Central day first. All the gating lives in
  // nightlyCatchup (due, 11:05 UTC window, PC until afternoon, atomic
  // claim); the module is imported lazily and runs AFTER the response, so
  // the monitor's answer - the a.73 contract, five fields, fast - does not
  // change by a byte. Amplification is bounded: an anonymous flood can
  // trigger at most one read-only pass per day, the same one the pulse runs.
  try {
    if (catchupWindowOpen(new Date())) {
      after(async () => {
        try {
          const { nightlyCatchup } = await import("@/lib/projrepair");
          const r = await nightlyCatchup();
          if (!r.skipped) console.log("beat: nightly catch-up ran", JSON.stringify(r).slice(0, 400));
        } catch (err) {
          console.error("beat: nightly catch-up failed", err);
        }
      });
    }
  } catch (err) {
    // after() throws outside a request scope (tests); the beat never fails for it.
    console.warn("beat: catch-up not scheduled", err instanceof Error ? err.message : err);
  }
  return NextResponse.json({
    ok: true,
    version: APP_VERSION,
    at: new Date().toISOString(),
    ms: Date.now() - t0,
    calendar,
  });
}
