/**
 * Session tokens.
 *
 * What this replaces, and why. Until a.52 the session token was
 * `base64("atlas:" + ATLAS_PASSCODE)` - a reversible encoding of the passcode
 * itself. It was identical for every session, it never expired, it could not
 * be revoked, and it sat in a 30-day cookie. Anyone who read the cookie once
 * had the passcode, and the passcode is the whole gate: rate M/api/admin/gitM,
 * every route, everything. claude/rate-s43.md scored security 4/10 and put
 * this at the top of the fix list.
 *
 * What it is now: `v1.<id>.<expiry>.<signature>`, where the signature is
 * HMAC-SHA256 over `id.expiry`. The id is 32 random bytes, so two sessions are
 * never the same token; the expiry is inside the signed payload, so a stale
 * cookie is rejected by arithmetic rather than by trust; and nothing in the
 * token can be turned back into the passcode.
 *
 * Two deliberate choices worth defending:
 *
 * 1. STATELESS. The gate in src/proxy.ts runs on every single request, in the
 *    edge runtime, with no database. A server-side session table would put a
 *    Postgres round trip in front of every page load and every voice frame,
 *    on a Neon free plan that scales to zero after five minutes idle. HMAC
 *    buys the important half - the cookie stops BEING the secret - without
 *    that cost. The half it does not buy is instant revocation; rotating
 *    ATLAS_SESSION_SECRET (or ATLAS_PASSCODE) invalidates every session at once,
 *    which for a single-user system is the revocation that matters.
 *
 * 2. LEGACY TOKENS ARE STILL ACCEPTED, for now. Rejecting them would have
 *    logged the Owner out the moment this merged, mid-session, with no warning.
 *    Login always mints a v1 token, so one sign-in moves them across; setting
 *    ATLAS_LEGACY_SESSION=off in Vercel then closes the old shape for good and
 *    needs no deploy. Until that is set, the security win is only partial -
 *    which is the honest way to say it.
 */

const V1 = "v1";
const DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // matches the cookie maxAge

/** The HMAC key. Falls back to the passcode so no new env var is REQUIRED. */
export function sessionSecret(): string {
  return process.env.ATLAS_SESSION_SECRET ?? process.env.ATLAS_PASSCODE ?? "atlas";
}

/**
 * The pre-a.52 token: a reversible encoding of the passcode. Exported only so
 * the gate can still recognise a cookie that was issued before this shipped,
 * and so a test can assert it is exactly as weak as claimed.
 */
export function legacySessionToken(): string {
  const pass = process.env.ATLAS_PASSCODE ?? "atlas";
  return utf8Base64(`atlas:${pass}`);
}

/**
 * base64 of the UTF-8 bytes, which is what Buffer.from(s).toString("base64")
 * did before this file moved to the edge-safe API. Bare btoa() would THROW on
 * any character above U+00FF - and this function is called by the gate on
 * every request, so a passcode with one accented letter in it would have
 * turned into a 500 on every route in the app rather than a failed login.
 */
export function utf8Base64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** Whether the old shape is still admitted. Off by env, no deploy needed. */
export function legacyAccepted(): boolean {
  const v = (process.env.ATLAS_LEGACY_SESSION ?? "on").toLowerCase();
  return v !== "off" && v !== "false" && v !== "0";
}

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(payload: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return b64url(new Uint8Array(sig));
}

/**
 * Compare without leaking where two strings first differ. Signatures are the
 * one place a naive `===` is a real (if narrow) oracle, and the fix costs
 * nothing.
 */
export function timingSafeStringEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** A fresh session token. `id` and `nowMs` are injectable so tests are exact. */
export async function mintSessionToken(
  secret: string,
  opts: { id?: string; nowMs?: number; ttlMs?: number } = {}
): Promise<string> {
  const id =
    opts.id ?? b64url(crypto.getRandomValues(new Uint8Array(32)));
  const now = opts.nowMs ?? Date.now();
  const exp = Math.floor((now + (opts.ttlMs ?? DEFAULT_TTL_MS)) / 1000);
  const payload = `${id}.${exp}`;
  return `${V1}.${payload}.${await hmac(payload, secret)}`;
}

export type SessionVerdict =
  | { valid: true; id: string; expiresAt: number }
  | { valid: false; reason: "malformed" | "expired" | "bad-signature" };

/**
 * Verify a v1 token. Every rejection names its reason, because "invalid
 * session" in a log is the kind of message that costs an hour later.
 */
export async function verifySessionToken(
  token: string,
  secret: string,
  nowMs: number = Date.now()
): Promise<SessionVerdict> {
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 4 || parts[0] !== V1)
    return { valid: false, reason: "malformed" };
  const [, id, expRaw, sig] = parts;
  const exp = Number(expRaw);
  if (!id || !Number.isInteger(exp) || exp <= 0)
    return { valid: false, reason: "malformed" };

  const expected = await hmac(`${id}.${exp}`, secret);
  // Signature FIRST: an expired-but-unsigned token should not be told that its
  // only problem was the clock.
  if (!timingSafeStringEqual(sig, expected))
    return { valid: false, reason: "bad-signature" };
  if (nowMs >= exp * 1000) return { valid: false, reason: "expired" };
  return { valid: true, id, expiresAt: exp * 1000 };
}

/** What the gate calls: v1 if it verifies, else the legacy shape if allowed. */
export async function isValidSession(
  cookie: string | undefined,
  nowMs: number = Date.now()
): Promise<boolean> {
  if (!cookie) return false;
  // This runs in the gate, on every request. A throw here would be a 500 on
  // every route in the app; a false is a redirect to the login page the Owner can
  // actually get past. Failing closed and RECOVERABLY is the right trade.
  try {
    if (cookie.startsWith(V1 + ".")) {
      const v = await verifySessionToken(cookie, sessionSecret(), nowMs);
      return v.valid;
    }
    return (
      legacyAccepted() && timingSafeStringEqual(cookie, legacySessionToken())
    );
  } catch (err) {
    console.error("[auth] session check threw; refusing the cookie", err);
    return false;
  }
}

/**
 * The client IP, taken from a header the CLIENT cannot forge.
 *
 * rate-s43 flagged the login limiter for keying on
 * `x-forwarded-for.split(",")[0]` - the FIRST value, which is whatever the
 * caller put there. Anyone wanting more than 8 attempts per 15 minutes only
 * had to vary that string. Vercel sets x-vercel-forwarded-for itself and does
 * not let an inbound copy through, so it is preferred; x-real-ip is the same
 * idea one layer down; and if only x-forwarded-for exists, the LAST entry is
 * the one the nearest proxy appended and the only one not attacker-chosen.
 */
export function clientIp(headers: {
  get(name: string): string | null;
}): string {
  const vercel = headers.get("x-vercel-forwarded-for");
  if (vercel) return vercel.split(",")[0].trim() || "unknown";
  const real = headers.get("x-real-ip");
  if (real) return real.trim() || "unknown";
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff.split(",").map((p) => p.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return "unknown";
}
