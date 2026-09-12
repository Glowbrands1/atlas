import { describe, it, expect, vi, beforeEach } from "vitest";
import { APP_VERSION } from "@/lib/version";

/**
 * a.73 - tests for GET /api/beat, shipped in a.71.
 *
 * This route exists to be hit by a stranger every five minutes for ever, and
 * its whole value is that its answer means one specific thing. Two properties
 * carry that and both are tested here:
 *
 *   - it answers 200 when ATLAS is up, INCLUDING when Google is broken. A
 *     monitor that goes red because someone else's API is having a bad
 *     afternoon trains the Owner to ignore the alert that matters.
 *   - it is anonymous, so it must never put anything in the body that a
 *     stranger should not have.
 */

const guardedGoogleRefresh = vi.fn();
vi.mock("@/lib/calendar-refresh", () => ({
  guardedGoogleRefresh: () => guardedGoogleRefresh(),
}));

// a.78 - the beat also drives the uptime monitor. Stubbed here: these tests
// are about the beat's own contract, and uptime has its own suite.
const runUptimeChecks = vi.fn(async () => ({ skipped: true, results: [], transitions: [], at: "" }));
vi.mock("@/lib/uptime", () => ({ runUptimeChecks: () => runUptimeChecks() }));

const { GET } = await import("../beat/route");

const summary = (over: Record<string, unknown> = {}) => ({
  ok: true, accounts: 1, events: 9, added: 1, updated: 0, removed: 0,
  changed: 1, errors: [], at: "2026-08-21T22:00:00.000Z", ...over,
});

beforeEach(() => {
  guardedGoogleRefresh.mockReset();
  guardedGoogleRefresh.mockResolvedValue(summary());
});

interface BeatBody {
  ok: boolean;
  version: string;
  at: string;
  ms: number;
  calendar: { ok: boolean; skipped: boolean; changed: number; at: string; error?: string };
}

async function body() {
  const res = await GET();
  return { status: res.status, json: (await res.json()) as BeatBody };
}

describe("what the monitor sees", () => {
  it("answers 200 with the live version", async () => {
    const { status, json } = await body();
    expect(status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.version).toBe(APP_VERSION);
  });

  it("runs the uptime round on the same heartbeat, and tells the caller nothing about it", async () => {
    const { json } = await body();
    expect(runUptimeChecks).toHaveBeenCalled();
    expect("uptime" in json).toBe(false);
  });

  it("still answers 200 when the uptime round throws", async () => {
    runUptimeChecks.mockRejectedValueOnce(new Error("neon down"));
    const { status } = await body();
    expect(status).toBe(200);
  });

  it("stamps a parseable time and a duration", async () => {
    const { json } = await body();
    expect(Number.isNaN(Date.parse(json.at))).toBe(false);
    expect(typeof json.ms).toBe("number");
    expect(json.ms).toBeGreaterThanOrEqual(0);
  });

  it("passes the calendar result through", async () => {
    const { json } = await body();
    expect(json.calendar).toMatchObject({
      ok: true, skipped: false, changed: 1, at: "2026-08-21T22:00:00.000Z",
    });
  });

  it("reports a skipped refresh as skipped rather than as a sync", async () => {
    guardedGoogleRefresh.mockResolvedValue(summary({ skipped: true, changed: 0 }));
    const { json } = await body();
    expect(json.calendar).toMatchObject({ skipped: true, changed: 0 });
  });

  it("normalises a missing skipped flag to false, not undefined", async () => {
    // The body is read by a monitor and by people. An absent field and a
    // false field are the same fact and should look the same.
    const { json } = await body();
    expect(json.calendar.skipped).toBe(false);
  });
});

describe("when Google is the thing that is broken", () => {
  it("still answers 200 - the alert means ATLAS, not Google", async () => {
    guardedGoogleRefresh.mockRejectedValue(new Error("google 503"));
    const { status, json } = await body();
    expect(status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.calendar).toMatchObject({ ok: false, changed: 0, error: "sync failed" }); // generic on purpose: /api/beat is public
  });

  it("still answers 200 when an account failed but the sync did not throw", async () => {
    guardedGoogleRefresh.mockResolvedValue(
      summary({ ok: false, errors: ["work@example.com: invalid_grant"] })
    );
    const { status, json } = await body();
    expect(status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.calendar.ok).toBe(false);
  });

  it("survives something that is not an Error being thrown", async () => {
    guardedGoogleRefresh.mockRejectedValue("a string, because JavaScript");
    const { status, json } = await body();
    expect(status).toBe(200);
    expect(json.calendar.error).toBe("sync failed");
  });
});

describe("what an anonymous caller must NOT be told", () => {
  it("returns a fixed set of fields and nothing else", async () => {
    const { json } = await body();
    expect(Object.keys(json).sort()).toEqual(["at", "calendar", "ms", "ok", "version"]);
  });

  it("never leaks account addresses or event counts", async () => {
    // The upstream summary carries per-account errors and an event total.
    // Neither belongs in a body a stranger can read every five minutes.
    guardedGoogleRefresh.mockResolvedValue(
      summary({ ok: false, errors: ["owner@example.com: invalid_grant"], events: 412 })
    );
    const { json } = await body();
    const text = JSON.stringify(json);
    expect(text).not.toContain("owner@example.com");
    expect(text).not.toContain("412");
    expect(Object.keys(json.calendar).sort()).toEqual(["at", "changed", "ok", "skipped"]);
  });

  it("does not put a stack trace in the body when the sync throws", async () => {
    const err = new Error("google 503");
    guardedGoogleRefresh.mockRejectedValue(err);
    const { json } = await body();
    expect(JSON.stringify(json)).not.toContain("at ");
    expect(json.calendar.error).toBe("sync failed"); // upstream message never reaches an anon caller
  });
});
