import { NextRequest, NextResponse, after } from "next/server";
import { timingSafeEqual } from "crypto";
import { clientIp, mintSessionToken, sessionSecret } from "@/lib/auth";
import { loginLimiter, MAX_ATTEMPTS } from "@/lib/ratelimit";
import { noteFailedLogin, noteLoginSuccess } from "@/lib/security-alerts";
import {
  DEVICE_COOKIE,
  DEVICE_COOKIE_MAX_AGE,
  deviceIdFor,
  isAutomationRequest,
} from "@/lib/login-trust";

/**
 * Login with brute-force protection: per-IP sliding window, 8 attempts per 15
 * minutes. In-memory per serverless instance - a determined distributed
 * attacker still meets the passcode's entropy; this closes the cheap
 * single-source loop.
 *
 * a.52 changed two things rate-s43 found.
 *
 * The KEY. This used to be `x-forwarded-for.split(",")[0]` - the first value,
 * which is whatever the caller wrote. A limit whose key is chosen by the
 * person being limited is not a limit. clientIp() now prefers headers the
 * platform sets and the client cannot forge.
 *
 * The COOKIE. It used to carry base64("atlas:" + ATLAS_PASSCODE) - the same
 * reversible value for every session, with no expiry and no way to revoke it.
 * It now carries a signed, random, expiring token; see src/lib/auth.ts.
 */

const TTL_MS = 60 * 60 * 24 * 30 * 1000;

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export async function POST(req: NextRequest) {
  const ip = clientIp(req.headers);
  const now = Date.now();
  // a.117 - is this a script that has proved itself? Checked once, up front,
  // because it changes what BOTH outcomes below mean: a wrong passcode from a
  // verified script is a gate self-test, and a right one is not news.
  const automation = isAutomationRequest(req.headers);

  if (loginLimiter.blocked(ip, now)) {
    return NextResponse.json(
      { error: "Too many attempts — try again in a few minutes." },
      { status: 429 }
    );
  }

  const { passcode } = await req.json().catch(() => ({ passcode: "" }));
  const expected = process.env.ATLAS_PASSCODE ?? "atlas";

  if (typeof passcode !== "string" || !safeEqual(passcode, expected)) {
    loginLimiter.fail(ip, now);
    const lockedOut = loginLimiter.blocked(ip, now);
    const left = Math.max(0, MAX_ATTEMPTS - loginLimiter.count(ip, now));
    // s06 - record the attempt and, when the limiter trips, alert the Owner.
    // Runs AFTER the response so a slow push/email never delays the 401, and
    // is best-effort so an alerting failure can never turn a wrong passcode
    // into a 500. `after` throws outside a request scope (unit tests call the
    // handler directly), so it is guarded exactly as /api/beat guards its own.
    try {
      after(() => noteFailedLogin(ip, lockedOut, now, automation).catch(() => {}));
    } catch {
      /* no request scope (tests) — the 401 below is the contract that matters */
    }
    return NextResponse.json(
      { error: "Wrong passcode", attemptsLeft: left },
      { status: 401 }
    );
  }

  loginLimiter.succeed(ip);
  // s06 - a correct passcode is the moment a break-in would succeed. Tell the
  // Owner every time (they sign in rarely), so a sign-in they did not perform
  // reaches them while they can still rotate the passcode.
  const ua = req.headers.get("user-agent") ?? "";
  // a.117 - the device id has to be decided HERE, synchronously, because it
  // rides back on this response as a cookie; the lookup that decides whether
  // it is already known happens afterwards, off the critical path. A browser
  // that already holds a valid id keeps it - that is what makes it
  // recognisable next time.
  let deviceId: string | undefined;
  try {
    deviceId = deviceIdFor(req.cookies.get(DEVICE_COOKIE)?.value);
  } catch {
    /* no cookie jar (tests) — the sign-in still works, it just cannot be remembered */
  }
  try {
    after(() =>
      noteLoginSuccess(ip, ua, now, { automation, deviceId }).catch(() => {})
    );
  } catch {
    /* no request scope (tests) */
  }
  const res = NextResponse.json({ ok: true });
  // Not set for a verified script: a curl call is not a device to recognise,
  // and handing one a trust cookie would let a later call inherit silence.
  if (deviceId && !automation) {
    res.cookies.set(DEVICE_COOKIE, deviceId, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: DEVICE_COOKIE_MAX_AGE,
      path: "/",
    });
  }
  res.cookies.set("atlas_session", await mintSessionToken(sessionSecret(), { nowMs: now, ttlMs: TTL_MS }), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: TTL_MS / 1000,
    path: "/",
  });
  return res;
}
