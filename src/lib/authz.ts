import { NextRequest, NextResponse } from "next/server";
import { isValidSession, timingSafeStringEqual } from "@/lib/auth";

/**
 * s06 - in-route authorization backstop for the admin surface.
 *
 * rate-s43 and the s06 audit both flagged the same shape: every /api/admin/*
 * route trusts src/proxy.ts ENTIRELY and re-checks nothing. The proxy gate is
 * sound today, but it is a single `if`, and the routes it guards are the
 * highest-blast-radius in the app - repo write and merge, PC-helper repairs,
 * server-side fetches. One regression in the matcher or the CRON branch would
 * expose all of them at once, with no second line.
 *
 * The agents bridge and /api/helper already re-verify their own bearer secret
 * in-route (defense in depth); this gives the admin routes the same property.
 * It admits EXACTLY what the proxy admits for /api/admin/* - a valid session
 * cookie, or the CRON_SECRET bearer - so a legitimate caller (the Owner's
 * browser, or Vercel cron) is never newly refused, while a request that
 * somehow reaches the handler without either is stopped here too.
 *
 * The bearer compare is constant-time, unlike the `===` the proxy still uses;
 * both are correct, this one also closes the (weak, network-bounded) timing
 * oracle the audit noted.
 */
export async function assertPrivileged(
  req: NextRequest
): Promise<NextResponse | null> {
  const auth = req.headers.get("authorization");
  const cron = process.env.CRON_SECRET;
  if (cron && auth && timingSafeStringEqual(auth, "Bearer " + cron)) return null;

  if (await isValidSession(sessionCookie(req))) return null;

  return NextResponse.json({ error: "unauthorized" }, { status: 401 });
}

/**
 * The session cookie, read the way that works everywhere. NextRequest.cookies
 * is the intended API in production, but this helper is also called with a
 * plain Request in unit tests, where `.cookies` does not exist - so it falls
 * back to parsing the Cookie header rather than throwing (a throw here would
 * turn the auth check into a 500 instead of a clean 401).
 */
function sessionCookie(req: NextRequest): string | undefined {
  try {
    const c = req.cookies?.get?.("atlas_session")?.value;
    if (c) return c;
  } catch {
    /* no NextRequest cookie jar — fall through to the header */
  }
  const raw = req.headers.get("cookie") ?? "";
  const m = raw.match(/(?:^|;\s*)atlas_session=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : undefined;
}
