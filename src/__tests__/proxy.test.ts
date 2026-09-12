import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "../proxy";
import { mintSessionToken, sessionSecret } from "@/lib/auth";

/**
 * a.58, item E3 - the first tests that exercise a ROUTE rather than a pure
 * function.
 *
 * proxy.ts is the right first one. Every request to ATLAS passes through it,
 * and the three routes queue.md named as skipped by the 15 gates -
 * /api/login, /api/helper, /api/agents/llm - are all special cases INSIDE
 * it. Testing the gate covers all three boundaries at once, and covers them
 * where the decision is actually made.
 *
 * What the gates could never check from outside: that a refusal still
 * carries its security headers, and that a bearer path does not open when
 * its secret is unset.
 */

const ORIGIN = "https://atlas.test";

function get(path: string, headers: Record<string, string> = {}) {
  return new NextRequest(ORIGIN + path, { headers });
}

const saved: Record<string, string | undefined> = {};
const KEYS = [
  "HELPER_SECRET",
  "AGENT_BRIDGE_SECRET",
  "CRON_SECRET",
  "ATLAS_SESSION_SECRET",
  "ATLAS_PASSCODE",
  "ATLAS_LEGACY_SESSION",
];

beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  process.env.HELPER_SECRET = "helper-secret";
  process.env.AGENT_BRIDGE_SECRET = "bridge-secret";
  process.env.CRON_SECRET = "cron-secret";
  process.env.ATLAS_SESSION_SECRET = "test-session-secret";
  process.env.ATLAS_LEGACY_SESSION = "off";
});

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

async function validCookie(): Promise<string> {
  return mintSessionToken(sessionSecret(), { nowMs: Date.now(), ttlMs: 60_000 });
}

describe("what passes without a session at all", () => {
  it("lets the login page and its route through", async () => {
    for (const p of ["/login", "/api/login"])
      expect((await proxy(get(p))).status, p).toBe(200);
  });

  /**
   * A CSP report that 401s is a report nobody reads, which makes the whole
   * report-only deployment worthless.
   */
  it("lets CSP violation reports through", async () => {
    expect((await proxy(get("/api/csp-report"))).status).toBe(200);
  });

  /**
   * a.71 - the external uptime monitor is anonymous by definition. This test
   * exists because the queue spent two sessions pointing that monitor at
   * /api/pulse, which is bearer-gated and would have reported ATLAS down for
   * ever. A public door needs a test that says it is public.
   */
  it("lets the uptime beat through, and only at that exact path", async () => {
    expect((await proxy(get("/api/beat"))).status).toBe(200);
    expect((await proxy(get("/api/beat/anything"))).status).toBe(401);
  });

  it("still refuses the daily pulse without its bearer", async () => {
    expect((await proxy(get("/api/pulse"))).status).toBe(401);
  });

  it("lets the PWA shell through", async () => {
    for (const p of ["/_next/static/x.js", "/favicon.ico", "/manifest.webmanifest", "/sw.js", "/icon-512.png"])
      expect((await proxy(get(p))).status, p).toBe(200);
  });
});

describe("what does not", () => {
  it("refuses an API route with 401 and no redirect", async () => {
    const res = await proxy(get("/api/chat"));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("sends a page to the login screen instead of a 401", async () => {
    const res = await proxy(get("/hub"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(ORIGIN + "/login");
  });

  it("refuses a forged cookie", async () => {
    const forged = "v1.deadbeef.99999999999.notavalidmac";
    expect((await proxy(get("/api/chat", { cookie: "atlas_session=" + forged }))).status).toBe(401);
  });

  it("refuses the pre-a.52 passcode cookie once ATLAS_LEGACY_SESSION is off", async () => {
    process.env.ATLAS_PASSCODE = "hunter2";
    const legacy = Buffer.from("atlas:hunter2").toString("base64");
    expect((await proxy(get("/api/chat", { cookie: "atlas_session=" + legacy }))).status).toBe(401);
  });

  it("admits a real session", async () => {
    const res = await proxy(get("/api/chat", { cookie: "atlas_session=" + (await validCookie()) }));
    expect(res.status).toBe(200);
  });
});

describe("the bearer-token doors", () => {
  const doors = [
    { path: "/api/helper", env: "HELPER_SECRET", secret: "helper-secret" },
    { path: "/api/agents/llm", env: "AGENT_BRIDGE_SECRET", secret: "bridge-secret" },
    { path: "/api/pulse", env: "CRON_SECRET", secret: "cron-secret" },
    { path: "/api/admin/git", env: "CRON_SECRET", secret: "cron-secret" },
  ];

  it("opens for the right bearer", async () => {
    for (const d of doors) {
      const res = await proxy(get(d.path, { authorization: "Bearer " + d.secret }));
      expect(res.status, d.path).toBe(200);
    }
  });

  it("stays shut for the wrong one", async () => {
    for (const d of doors) {
      const res = await proxy(get(d.path, { authorization: "Bearer wrong" }));
      expect(res.status, d.path).toBe(401);
    }
  });

  /**
   * The failure mode worth a test of its own: an UNSET secret must not read
   * as a match. The guard is written `secret && auth === ...`, and dropping
   * that first clause would turn a variable nobody set into an open door.
   */
  it("does not open when its secret is not configured", async () => {
    for (const d of doors) {
      delete process.env[d.env];
      const res = await proxy(get(d.path, { authorization: "Bearer undefined" }));
      expect(res.status, d.path + " with " + d.env + " unset").toBe(401);
      const res2 = await proxy(get(d.path));
      expect(res2.status, d.path + " with no header at all").toBe(401);
    }
  });

  it("still lets a signed-in the Owner use them from the dashboard", async () => {
    const cookie = "atlas_session=" + (await validCookie());
    for (const d of doors)
      expect((await proxy(get(d.path, { cookie }))).status, d.path).toBe(200);
  });
});

describe("security headers", () => {
  const expected: [string, string][] = [
    ["X-Frame-Options", "DENY"],
    ["X-Content-Type-Options", "nosniff"],
    ["Referrer-Policy", "same-origin"],
  ];

  it("stamps them on a normal pass", async () => {
    const res = await proxy(get("/api/chat", { cookie: "atlas_session=" + (await validCookie()) }));
    for (const [h, v] of expected) expect(res.headers.get(h), h).toBe(v);
  });

  /**
   * a.52 found both refusal paths returning with no headers at all. A 401
   * and a redirect are responses too, and they are the two an attacker sees
   * most often.
   */
  it("stamps them on the 401 as well", async () => {
    const res = await proxy(get("/api/chat"));
    for (const [h, v] of expected) expect(res.headers.get(h), h).toBe(v);
    expect(res.headers.get("Content-Security-Policy-Report-Only")).toBeTruthy();
  });

  it("stamps them on the login redirect as well", async () => {
    const res = await proxy(get("/hub"));
    for (const [h, v] of expected) expect(res.headers.get(h), h).toBe(v);
    expect(res.headers.get("Content-Security-Policy-Report-Only")).toBeTruthy();
  });

  it("keeps the CSP report-only, not enforcing", async () => {
    const res = await proxy(get("/api/chat"));
    expect(res.headers.get("Content-Security-Policy")).toBeNull();
  });

  it("gives the reporting endpoint an absolute url", async () => {
    const res = await proxy(get("/api/chat"));
    const header = res.headers.get("Reporting-Endpoints") ?? "";
    expect(header).toContain(ORIGIN + "/api/csp-report");
  });

  it("allows the microphone and nothing else", async () => {
    const res = await proxy(get("/api/chat"));
    const pp = res.headers.get("Permissions-Policy") ?? "";
    expect(pp).toContain("microphone=(self)");
    expect(pp).toContain("camera=()");
    expect(pp).toContain("geolocation=()");
  });
});
