import { NextRequest, NextResponse } from "next/server";
import { isValidSession, timingSafeStringEqual } from "@/lib/auth";
import { CSP, cspHeaderName } from "@/lib/csp";

/**
 * Single-user gate (Next 16 `proxy` convention - the old `middleware.ts`
 * name is deprecated). Everything requires the atlas_session cookie except
 * login and public PWA assets. Also stamps security headers on every response.
 */

/**
 * The security headers below are stamped on every response. The CSP itself
 * lives in @/lib/csp - a.50 moved it there so its directives can be asserted
 * in a unit test without importing the Next runtime. It is still REPORT-ONLY;
 * the reasoning, and the two browser-side origins it must never lose, are
 * documented at the top of that file.
 */

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (
    pathname.startsWith("/login") ||
    // s06 - exact match, not a prefix. Nothing else should ever inherit the
    // unauthenticated login door: a future /api/login-* route would silently
    // become public under startsWith. The page /login keeps its prefix
    // because Next serves its assets beneath it.
    pathname === "/api/login" ||
    // The browser posts CSP violations without the session cookie, and a
    // report that 401s is a report nobody ever reads. The route itself
    // writes only same-origin reports, as capped distinct kinds (a.39).
    // s06 - exact match, same reasoning as /api/login.
    pathname === "/api/csp-report" ||
    // a.71 - the external uptime pinger has no session and never will. This
    // is an exact match, not a prefix: nothing else may inherit the door.
    pathname === "/api/beat" ||
    // a.122 - the public privacy policy and terms pages Google's Auth Platform
    // requires before an app with Gmail scopes may leave Testing (where every
    // refresh token dies after seven days). Exact matches: nothing inherits.
    pathname === "/privacy" ||
    pathname === "/terms" ||
    pathname.startsWith("/_next") ||
    pathname === "/favicon.ico" ||
    pathname === "/icon.svg" ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/sw.js" ||
    pathname === "/icon-192.png" ||
    pathname === "/icon-512.png" ||
    pathname === "/apple-touch-icon.png"
  ) {
    return withSecurityHeaders(NextResponse.next(), req);
  }

  // Cron/automation path: reflect + pulse + admin APIs with the CRON_SECRET bearer token.
  if (
    pathname.startsWith("/api/reflect") ||
    pathname.startsWith("/api/pulse") ||
    pathname.startsWith("/api/admin/")
  ) {
    const auth = req.headers.get("authorization");
    const secret = process.env.CRON_SECRET;
    if (secret && auth && timingSafeStringEqual(auth, `Bearer ${secret}`)) {
      return withSecurityHeaders(NextResponse.next(), req);
    }
  }

  // PC helper daemon: outbound-only worker on the Owner's computer, with its own
  // bearer secret (never the session cookie). The route re-verifies it.
  // s11 - the holdings importer. Its own secret, not CRON_SECRET: the daily
  // job's prompt carries whatever key it uses in plain text, and CRON_SECRET
  // also opens /api/admin/git. Re-checked inside the route as well.
  if (pathname === "/api/finances/holdings") {
    const auth = req.headers.get("authorization");
    const secret = process.env.HOLDINGS_INGEST_SECRET;
    if (secret && auth && timingSafeStringEqual(auth, "Bearer " + secret)) {
      return withSecurityHeaders(NextResponse.next(), req);
    }
  }

  if (pathname.startsWith("/api/helper")) {
    const auth = req.headers.get("authorization");
    const secret = process.env.HELPER_SECRET;
    if (secret && auth && timingSafeStringEqual(auth, "Bearer " + secret)) {
      return withSecurityHeaders(NextResponse.next(), req);
    }
  }

  // ElevenLabs Agents custom-LLM bridge: server-to-server with its own
  // bearer secret (never the session cookie). The route re-verifies it.
  if (pathname.startsWith("/api/agents/llm")) {
    const auth = req.headers.get("authorization");
    const secret = process.env.AGENT_BRIDGE_SECRET;
    if (secret && auth && timingSafeStringEqual(auth, "Bearer " + secret)) {
      return withSecurityHeaders(NextResponse.next(), req);
    }
  }

  // a.52: the cookie is no longer the passcode. isValidSession verifies an
  // HMAC over a random id and an expiry, and (until ATLAS_LEGACY_SESSION=off)
  // still recognises a cookie issued before that shipped, so merging this
  // did not sign the Owner out mid-session. See src/lib/auth.ts.
  const session = req.cookies.get("atlas_session")?.value;
  if (await isValidSession(session)) {
    return withSecurityHeaders(NextResponse.next(), req);
  }

  // The two refusal paths used to skip the header stamp entirely, so the
  // 401 body and the login redirect were the only responses ATLAS served with
  // no security headers on them at all. Now they get the same treatment.
  if (pathname.startsWith("/api/")) {
    return withSecurityHeaders(
      NextResponse.json({ error: "unauthorized" }, { status: 401 }),
      req
    );
  }
  return withSecurityHeaders(
    NextResponse.redirect(new URL("/login", req.url)),
    req
  );
}

function withSecurityHeaders(res: NextResponse, req: NextRequest): NextResponse {
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "same-origin");
  res.headers.set(
    "Permissions-Policy",
    "camera=(), geolocation=(), microphone=(self)"
  );
  // Absolute, not relative: the Reporting API resolves this itself and an
  // absolute url removes any question about what it resolves against.
  res.headers.set(
    "Reporting-Endpoints",
    'csp-endpoint="' + new URL("/api/csp-report", req.url).toString() + '"'
  );
  // s06 - the CSP header NAME is now chosen by cspHeaderName(): report-only
  // by default (unchanged behaviour), or the enforcing Content-Security-Policy
  // when CSP_ENFORCE is set. The directive string is the same either way, so
  // the Owner can promote from the Vercel dashboard with no deploy - after
  // watching the report sink stay quiet through a real voice call, exactly as
  // csp.ts has always advised.
  res.headers.set(cspHeaderName(), CSP);
  return res;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image).*)"],
};
