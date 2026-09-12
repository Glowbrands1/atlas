import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "../login/route";
import { isValidSession } from "@/lib/auth";
import { MAX_ATTEMPTS } from "@/lib/ratelimit";

/**
 * a.58, item E3. /api/login is one of the ten routes the 15 gates never
 * execute, and it is the one route that must work correctly while being
 * attacked. Everything here is about the two things a.52 changed and nothing
 * has verified end to end since.
 *
 * The limiter is a module-level singleton shared by every test in this file,
 * so each test uses its own client address. That is not a workaround - it is
 * the property being tested in "one address does not spend another's
 * budget".
 */

const PASSCODE = "correct-horse-battery";
let saved: string | undefined;
let savedSecret: string | undefined;

beforeEach(() => {
  saved = process.env.ATLAS_PASSCODE;
  savedSecret = process.env.ATLAS_SESSION_SECRET;
  process.env.ATLAS_PASSCODE = PASSCODE;
  process.env.ATLAS_SESSION_SECRET = "test-session-secret";
});

afterEach(() => {
  if (saved === undefined) delete process.env.ATLAS_PASSCODE;
  else process.env.ATLAS_PASSCODE = saved;
  if (savedSecret === undefined) delete process.env.ATLAS_SESSION_SECRET;
  else process.env.ATLAS_SESSION_SECRET = savedSecret;
});

function login(passcode: unknown, ip: string, extra: Record<string, string> = {}) {
  return POST(
    new NextRequest("https://atlas.test/api/login", {
      method: "POST",
      body: JSON.stringify({ passcode }),
      headers: { "content-type": "application/json", "x-real-ip": ip, ...extra },
    })
  );
}

describe("the wrong passcode", () => {
  it("is refused with 401 and a countdown, not a hint", async () => {
    const res = await login("nope", "10.0.0.1");
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("Wrong passcode");
    expect(body.attemptsLeft).toBe(MAX_ATTEMPTS - 1);
    expect(JSON.stringify(body)).not.toContain(PASSCODE);
  });

  it("sets no cookie", async () => {
    const res = await login("nope", "10.0.0.2");
    expect(res.cookies.get("atlas_session")).toBeUndefined();
  });

  /**
   * safeEqual compares Buffers and timingSafeEqual throws on a length
   * mismatch, so the length check in front of it is load-bearing.
   */
  it("does not throw on a passcode of a different length", async () => {
    expect((await login("x", "10.0.0.3")).status).toBe(401);
    expect((await login(PASSCODE + "-longer", "10.0.0.4")).status).toBe(401);
  });

  it("refuses a passcode that is not a string", async () => {
    for (const bad of [42, null, { toString: () => PASSCODE }, [PASSCODE]])
      expect((await login(bad, "10.0.0.5")).status, String(bad)).toBe(401);
  });

  it("refuses a body that is not JSON at all", async () => {
    const res = await POST(
      new NextRequest("https://atlas.test/api/login", {
        method: "POST",
        body: "not json",
        headers: { "content-type": "application/json", "x-real-ip": "10.0.0.6" },
      })
    );
    expect(res.status).toBe(401);
  });
});

describe("the right passcode", () => {
  it("returns ok and sets a session cookie", async () => {
    const res = await login(PASSCODE, "10.1.0.1");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const cookie = res.cookies.get("atlas_session");
    expect(cookie).toBeTruthy();
    expect(cookie!.httpOnly).toBe(true);
    expect(cookie!.sameSite).toBe("lax");
    expect(cookie!.path).toBe("/");
  });

  /**
   * The a.52 headline: the cookie used to BE the passcode, base64-encoded.
   * Anyone who read it once could mint it forever.
   */
  it("issues a cookie that is not derived from the passcode", async () => {
    const value = (await login(PASSCODE, "10.1.0.2")).cookies.get("atlas_session")!.value;
    expect(value).not.toContain(PASSCODE);
    expect(value).not.toContain(Buffer.from("atlas:" + PASSCODE).toString("base64"));
    expect(value.startsWith("v1.")).toBe(true);
  });

  it("issues a different cookie every time", async () => {
    const a = (await login(PASSCODE, "10.1.0.3")).cookies.get("atlas_session")!.value;
    const b = (await login(PASSCODE, "10.1.0.4")).cookies.get("atlas_session")!.value;
    expect(a).not.toBe(b);
  });

  it("issues a cookie the gate actually accepts", async () => {
    const value = (await login(PASSCODE, "10.1.0.5")).cookies.get("atlas_session")!.value;
    expect(await isValidSession(value)).toBe(true);
  });
});

describe("brute force", () => {
  it("blocks after the limit and stops answering with attemptsLeft", async () => {
    const ip = "10.2.0.1";
    for (let i = 0; i < MAX_ATTEMPTS; i++)
      expect((await login("nope", ip)).status, "attempt " + (i + 1)).toBe(401);
    const res = await login("nope", ip);
    expect(res.status).toBe(429);
    expect((await res.json()).error).toContain("Too many attempts");
  });

  /**
   * A locked-out address stays locked out even if it suddenly gets the
   * passcode right - otherwise the limiter is only a delay.
   */
  it("stays blocked even for the correct passcode", async () => {
    const ip = "10.2.0.2";
    for (let i = 0; i < MAX_ATTEMPTS; i++) await login("nope", ip);
    expect((await login(PASSCODE, ip)).status).toBe(429);
  });

  it("does not let one address spend another's budget", async () => {
    const ip = "10.2.0.3";
    for (let i = 0; i < MAX_ATTEMPTS; i++) await login("nope", ip);
    expect((await login("nope", ip)).status).toBe(429);
    expect((await login("nope", "10.2.0.4")).status).toBe(401);
  });

  it("forgives an address that gets it right before running out", async () => {
    const ip = "10.2.0.5";
    for (let i = 0; i < MAX_ATTEMPTS - 1; i++) await login("nope", ip);
    expect((await login(PASSCODE, ip)).status).toBe(200);
    const after = await login("nope", ip);
    expect((await after.json()).attemptsLeft).toBe(MAX_ATTEMPTS - 1);
  });

  /**
   * The a.52 fix that has never been exercised through the route: the
   * limiter key used to be the FIRST x-forwarded-for entry, which the caller
   * writes. Varying it was a free reset. x-real-ip is set by the platform,
   * and it wins.
   */
  it("cannot be reset by rewriting x-forwarded-for", async () => {
    const ip = "10.3.0.1";
    for (let i = 0; i < MAX_ATTEMPTS; i++)
      await login("nope", ip, { "x-forwarded-for": "1.2.3." + i });
    const res = await login("nope", ip, { "x-forwarded-for": "9.9.9.9" });
    expect(res.status).toBe(429);
  });

  it("prefers the header Vercel sets over both of them", async () => {
    const headers = { "x-forwarded-for": "5.5.5.5", "x-vercel-forwarded-for": "10.4.0.1" };
    for (let i = 0; i < MAX_ATTEMPTS; i++)
      await login("nope", "10.4.0.99", headers);
    expect((await login("nope", "10.4.0.98", headers)).status).toBe(429);
  });
});

/**
 * a.117 - the device cookie and the automation header.
 *
 * These live at the route because the cookie has to ride back on THIS
 * response: the id is chosen synchronously here, while the lookup that decides
 * whether it is already known happens afterwards in `after`. The policy itself
 * is unit-tested in lib/__tests__/login-trust.test.ts.
 */
describe("a.117 device cookie", () => {
  it("hands a new browser a device id to be recognised by next time", async () => {
    const res = await login(PASSCODE, "10.117.1.1");
    expect(res.status).toBe(200);
    const dev = res.cookies.get("atlas_device");
    expect(dev?.value).toMatch(/^dev_[0-9a-f]{32}$/);
  });

  it("keeps the id a browser already has - otherwise it is new every time", async () => {
    const existing = "dev_" + "a1b2c3d4".repeat(4);
    const res = await POST(
      new NextRequest("https://atlas.test/api/login", {
        method: "POST",
        body: JSON.stringify({ passcode: PASSCODE }),
        headers: {
          "content-type": "application/json",
          "x-real-ip": "10.117.1.2",
          cookie: `atlas_device=${existing}`,
        },
      })
    );
    expect(res.cookies.get("atlas_device")?.value).toBe(existing);
  });

  it("replaces a junk or forged cookie with a real id", async () => {
    const res = await POST(
      new NextRequest("https://atlas.test/api/login", {
        method: "POST",
        body: JSON.stringify({ passcode: PASSCODE }),
        headers: {
          "content-type": "application/json",
          "x-real-ip": "10.117.1.3",
          cookie: "atlas_device=../../etc/passwd",
        },
      })
    );
    const dev = res.cookies.get("atlas_device")?.value;
    expect(dev).toMatch(/^dev_[0-9a-f]{32}$/);
    expect(dev).not.toBe("../../etc/passwd");
  });

  it("outlives the session and is not readable by scripts on the page", async () => {
    const res = await login(PASSCODE, "10.117.1.4");
    const dev = res.cookies.get("atlas_device");
    expect(dev?.httpOnly).toBe(true);
    // A 30-day cookie would expire with the session and re-alert every month.
    expect(dev?.maxAge ?? 0).toBeGreaterThan(60 * 60 * 24 * 300);
  });

  it("is a different cookie from the session, never a replacement for it", async () => {
    const res = await login(PASSCODE, "10.117.1.5");
    expect(res.cookies.get("atlas_session")?.value).toBeTruthy();
    expect(res.cookies.get("atlas_device")?.value).not.toBe(
      res.cookies.get("atlas_session")?.value
    );
  });
});

describe("a.117 automation header", () => {
  const savedCron = process.env.CRON_SECRET;
  afterEach(() => {
    if (savedCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = savedCron;
  });

  it("still signs the script in - the header changes alerting, never access", async () => {
    process.env.CRON_SECRET = "cron-secret";
    const res = await login(PASSCODE, "10.117.2.1", { "x-atlas-automation": "cron-secret" });
    expect(res.status).toBe(200);
    expect(res.cookies.get("atlas_session")?.value).toBeTruthy();
  });

  it("gives a verified script NO device cookie", async () => {
    // A curl call is not a device to recognise, and a trust cookie handed to
    // one could be replayed later by a caller with no secret at all.
    process.env.CRON_SECRET = "cron-secret";
    const res = await login(PASSCODE, "10.117.2.2", { "x-atlas-automation": "cron-secret" });
    expect(res.cookies.get("atlas_device")).toBeUndefined();
  });

  it("treats a wrong secret as no secret - it still gets a device cookie", async () => {
    process.env.CRON_SECRET = "cron-secret";
    const res = await login(PASSCODE, "10.117.2.3", { "x-atlas-automation": "guessed" });
    expect(res.status).toBe(200);
    expect(res.cookies.get("atlas_device")?.value).toMatch(/^dev_[0-9a-f]{32}$/);
  });

  it("never lets the header buy access on its own", async () => {
    process.env.CRON_SECRET = "cron-secret";
    const res = await login("wrong-passcode", "10.117.2.4", {
      "x-atlas-automation": "cron-secret",
    });
    expect(res.status).toBe(401);
    expect(res.cookies.get("atlas_session")).toBeUndefined();
  });
});
