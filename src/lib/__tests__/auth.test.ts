import { describe, it, expect, beforeEach, afterAll } from "vitest";
import {
  clientIp,
  isValidSession,
  legacyAccepted,
  legacySessionToken,
  mintSessionToken,
  sessionSecret,
  timingSafeStringEqual,
  utf8Base64,
  verifySessionToken,
} from "../auth";

/**
 * rate-s43 put this at the top of the fix list: the session token WAS the
 * passcode, base64'd. Same value for every session, no expiry, no revocation,
 * 30-day cookie. These tests pin the replacement and, just as importantly,
 * pin the transition - because rejecting the old shape on merge would have
 * logged the Owner out mid-session with no warning.
 */

const SECRET = "test-secret";
const HEADERS = (h: Record<string, string>) => ({
  get: (n: string) => h[n.toLowerCase()] ?? null,
});

const saved = {
  passcode: process.env.ATLAS_PASSCODE,
  secret: process.env.ATLAS_SESSION_SECRET,
  legacy: process.env.ATLAS_LEGACY_SESSION,
};
beforeEach(() => {
  delete process.env.ATLAS_SESSION_SECRET;
  delete process.env.ATLAS_LEGACY_SESSION;
  process.env.ATLAS_PASSCODE = "hunter2";
});
afterAll(() => {
  for (const [k, v] of [
    ["ATLAS_PASSCODE", saved.passcode],
    ["ATLAS_SESSION_SECRET", saved.secret],
    ["ATLAS_LEGACY_SESSION", saved.legacy],
  ] as const)
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
});

describe("the old token, stated plainly", () => {
  it("is a reversible encoding of the passcode - this is the bug, asserted", () => {
    const t = legacySessionToken();
    expect(atob(t)).toBe("atlas:hunter2");
    expect(t).toBe(legacySessionToken());
  });
});

describe("mintSessionToken", () => {
  it("produces a v1 token with four dotted parts", async () => {
    const t = await mintSessionToken(SECRET, { nowMs: 0 });
    expect(t.split(".")).toHaveLength(4);
    expect(t.startsWith("v1.")).toBe(true);
  });

  it("is DIFFERENT every time - two sessions never share a token", async () => {
    const a = await mintSessionToken(SECRET);
    const b = await mintSessionToken(SECRET);
    expect(a).not.toBe(b);
  });

  it("reveals nothing about the passcode", async () => {
    const t = await mintSessionToken("hunter2");
    expect(t).not.toContain("hunter2");
    expect(t).not.toContain(btoa("atlas:hunter2"));
  });

  it("carries an expiry inside the signed payload", async () => {
    const t = await mintSessionToken(SECRET, { nowMs: 0, ttlMs: 60_000 });
    expect(Number(t.split(".")[2])).toBe(60);
  });
});

describe("verifySessionToken", () => {
  it("accepts a token it just minted", async () => {
    const t = await mintSessionToken(SECRET, { nowMs: 1_000_000 });
    const v = await verifySessionToken(t, SECRET, 1_000_000);
    expect(v.valid).toBe(true);
  });

  it("rejects a token signed with a different secret - rotation logs everyone out", async () => {
    const t = await mintSessionToken(SECRET, { nowMs: 0 });
    expect(await verifySessionToken(t, "rotated", 0)).toEqual({
      valid: false,
      reason: "bad-signature",
    });
  });

  it("rejects a tampered expiry, which is the whole point of signing it", async () => {
    const t = await mintSessionToken(SECRET, { nowMs: 0, ttlMs: 1000 });
    const [v, id, , sig] = t.split(".");
    const forged = [v, id, "9999999999", sig].join(".");
    expect(await verifySessionToken(forged, SECRET, 0)).toEqual({
      valid: false,
      reason: "bad-signature",
    });
  });

  it("rejects a tampered id", async () => {
    const t = await mintSessionToken(SECRET, { nowMs: 0, id: "aaaa" });
    const parts = t.split(".");
    parts[1] = "bbbb";
    const r = await verifySessionToken(parts.join("."), SECRET, 0);
    expect(r).toEqual({ valid: false, reason: "bad-signature" });
  });

  it("expires - a cookie is no longer a permanent credential", async () => {
    const t = await mintSessionToken(SECRET, { nowMs: 0, ttlMs: 1000 });
    expect((await verifySessionToken(t, SECRET, 999)).valid).toBe(true);
    expect(await verifySessionToken(t, SECRET, 1000)).toEqual({
      valid: false,
      reason: "expired",
    });
  });

  it("checks the signature BEFORE the clock, so a forgery is never told it was merely late", async () => {
    const t = await mintSessionToken(SECRET, { nowMs: 0, ttlMs: 1000 });
    const r = await verifySessionToken(t, "wrong", 10_000_000);
    expect(r).toEqual({ valid: false, reason: "bad-signature" });
  });

  it("calls junk malformed rather than throwing", async () => {
    for (const junk of ["", "v1", "v1.a.b", "v2.a.1.b", "v1..1.x", "v1.a.abc.x", "....", "v1.a.-5.x"])
      expect((await verifySessionToken(junk, SECRET, 0)).valid, junk).toBe(false);
    expect(
      await verifySessionToken(undefined as unknown as string, SECRET, 0)
    ).toEqual({ valid: false, reason: "malformed" });
  });
});

describe("isValidSession - the gate", () => {
  it("accepts a freshly minted v1 cookie", async () => {
    process.env.ATLAS_SESSION_SECRET = SECRET;
    const t = await mintSessionToken(SECRET, { nowMs: 5000 });
    expect(await isValidSession(t, 5000)).toBe(true);
  });

  it("still accepts the legacy cookie by default - merging must not log the Owner out", async () => {
    expect(await isValidSession(legacySessionToken())).toBe(true);
  });

  it("stops accepting it once ATLAS_LEGACY_SESSION is off, with no deploy", async () => {
    process.env.ATLAS_LEGACY_SESSION = "off";
    expect(legacyAccepted()).toBe(false);
    expect(await isValidSession(legacySessionToken())).toBe(false);
    const t = await mintSessionToken(sessionSecret());
    expect(await isValidSession(t)).toBe(true);
  });

  it("refuses an empty or missing cookie", async () => {
    expect(await isValidSession(undefined)).toBe(false);
    expect(await isValidSession("")).toBe(false);
  });

  it("refuses a v1-shaped cookie that is not signed", async () => {
    expect(await isValidSession("v1.abc.99999999999.zzzz")).toBe(false);
  });

  it("falls back to the passcode as the HMAC key when no secret is set", async () => {
    expect(sessionSecret()).toBe("hunter2");
    process.env.ATLAS_SESSION_SECRET = "explicit";
    expect(sessionSecret()).toBe("explicit");
  });
});

describe("timingSafeStringEqual", () => {
  it("agrees with === on the answer", () => {
    expect(timingSafeStringEqual("abc", "abc")).toBe(true);
    expect(timingSafeStringEqual("abc", "abd")).toBe(false);
    expect(timingSafeStringEqual("abc", "ab")).toBe(false);
    expect(timingSafeStringEqual("", "")).toBe(true);
  });
});

describe("clientIp", () => {
  /**
   * The finding: the login limiter keyed on x-forwarded-for.split(",")[0] -
   * the first value, which is whatever the caller sent. 8 attempts per 15
   * minutes is not a limit if the key is chosen by the person being limited.
   */
  it("ignores a client-supplied x-forwarded-for prefix", () => {
    expect(
      clientIp(
        HEADERS({
          "x-forwarded-for": "1.1.1.1, 9.9.9.9, 203.0.113.7",
        })
      )
    ).toBe("203.0.113.7");
  });

  it("prefers the header Vercel sets and will not pass through", () => {
    expect(
      clientIp(
        HEADERS({
          "x-vercel-forwarded-for": "203.0.113.7",
          "x-forwarded-for": "1.1.1.1",
          "x-real-ip": "2.2.2.2",
        })
      )
    ).toBe("203.0.113.7");
  });

  it("falls back through x-real-ip to x-forwarded-for", () => {
    expect(clientIp(HEADERS({ "x-real-ip": "2.2.2.2" }))).toBe("2.2.2.2");
    expect(clientIp(HEADERS({ "x-forwarded-for": "5.5.5.5" }))).toBe("5.5.5.5");
  });

  it("returns a single bucket rather than throwing when nothing is present", () => {
    expect(clientIp(HEADERS({}))).toBe("unknown");
    expect(clientIp(HEADERS({ "x-forwarded-for": " , , " }))).toBe("unknown");
  });
});

describe("the gate can never take the site down", () => {
  /**
   * The near-miss: the first draft called bare btoa(), which throws on any
   * character above U+00FF. isValidSession runs in the edge gate on EVERY
   * request, so one accented letter in ATLAS_PASSCODE would have been a 500 on
   * every route in the app - not a failed login, an outage.
   */
  it("handles a non-ASCII passcode instead of throwing", async () => {
    process.env.ATLAS_PASSCODE = "sesamocafé-\u00fcber";
    expect(() => legacySessionToken()).not.toThrow();
    expect(await isValidSession(legacySessionToken())).toBe(true);
    expect(await isValidSession("v1.a.b.c")).toBe(false);
  });

  it("matches what Buffer-based base64 produced before the move", async () => {
    for (const s of ["atlas:hunter2", "atlas:", "atlas:pässword", "atlas:\u00e9\u00e9\u00e9"])
      expect(utf8Base64(s)).toBe(Buffer.from(s).toString("base64"));
  });

  it("refuses rather than throws on a cookie that is not a string", async () => {
    expect(await isValidSession(123 as unknown as string)).toBe(false);
    expect(await isValidSession({} as unknown as string)).toBe(false);
  });
});
