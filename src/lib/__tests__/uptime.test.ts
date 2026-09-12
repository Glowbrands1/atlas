import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * a.78 - the uptime monitor. What is tested is what fails silently: the
 * verdict rule (a wrong judge() means either a site that is down reads as
 * up for ever, or the Owner gets texted about nothing), the arithmetic behind the
 * percentages on the Status page, and the transition logic - one alert per
 * edge, none per state, decided against the DATABASE and not module memory.
 */

const executed: string[] = [];
let verdicts: Record<string, boolean | null> = {};
let lastAge: number | null = null;

vi.mock("@/db", () => ({
  db: {
    execute: vi.fn(async (q: { queryChunks?: unknown[] } | unknown) => {
      const text = JSON.stringify(q);
      executed.push(text);
      if (text.includes("max(checked_at)")) return [{ age: lastAge }];
      if (text.includes("SELECT ok FROM uptime_checks")) {
        const m = /^\s*"\]\},"([a-z]+)"/.exec(text.split("WHERE site =")[1] ?? "");
        const site = m?.[1] ?? "";
        const v = verdicts[site];
        return v === null || v === undefined ? [] : [{ ok: v }];
      }
      if (text.includes("UPDATE uptime_incidents"))
        return [{ started_at: new Date(Date.now() - 10 * 60000).toISOString() }];
      return [];
    }),
  },
}));

const pushAll = vi.fn(async () => ({ sent: 0, failed: 0, removed: 0 }));
vi.mock("../push", () => ({ pushAll: (...a: unknown[]) => pushAll(...(a as [])) }));
const queueMessage = vi.fn(async () => ({ id: 1, status: "sent", note: "" }));
vi.mock("../messaging", () => ({
  queueMessage: (...a: unknown[]) => queueMessage(...(a as [])),
  OWNER_SMS_GATEWAY: "5555550100@carrier-gateway.example",
}));

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const { judge, uptimePct, percentile, runUptimeChecks, TIMEOUT_MS, MIN_GAP_MS } =
  await import("../uptime");
const { SITES } = await import("../sites");

function respond(status: number, body = "") {
  return Promise.resolve({ status, text: async () => body });
}

beforeEach(() => {
  executed.length = 0;
  verdicts = {};
  lastAge = null;
  pushAll.mockClear();
  queueMessage.mockClear();
  fetchMock.mockReset();
  fetchMock.mockImplementation((url: string) =>
    url.includes("/api/health") ? respond(200, '{"ok":true}') : respond(200, "<html>")
  );
});

describe("judge - what counts as up", () => {
  it("a redirect and an auth refusal are both UP: the edge answered", () => {
    expect(judge("orion", 302, 120, null).ok).toBe(true);
    expect(judge("atlas", 401, 90, null).ok).toBe(true);
  });
  it("a 5xx is down", () => {
    expect(judge("atlas", 503, 40, null)).toMatchObject({ ok: false, note: "HTTP 503" });
  });
  it("no response is down", () => {
    expect(judge("atlas", null, 9000, null).ok).toBe(false);
  });
  it("a response slower than the timeout is down even if it eventually came", () => {
    expect(judge("atlas", 200, TIMEOUT_MS + 1, null).ok).toBe(false);
  });
  it("Acme's door open with the building dark is down", () => {
    expect(judge("acme", 200, 100, { ok: false }).ok).toBe(false);
    expect(judge("acme", 200, 100, { ok: true }).ok).toBe(true);
  });
});

describe("arithmetic", () => {
  it("uptimePct is null with no data, two decimals otherwise", () => {
    expect(uptimePct([])).toBeNull();
    expect(uptimePct([true, true, true, false])).toBe(75);
    expect(uptimePct(new Array(287).fill(true).concat([false]))).toBe(99.65);
  });
  it("percentile is nearest-rank", () => {
    expect(percentile([], 95)).toBeNull();
    expect(percentile([10], 95)).toBe(10);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
  });
});

describe("runUptimeChecks - transitions, not states", () => {
  it("is skipped when a round ran inside the gap, read from the database", async () => {
    lastAge = MIN_GAP_MS - 1000;
    const r = await runUptimeChecks();
    expect(r.skipped).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("runs when the last round is old enough, and force ignores the gap", async () => {
    lastAge = MIN_GAP_MS - 1000;
    const forced = await runUptimeChecks(true);
    expect(forced.skipped).toBe(false);
    expect(forced.results.map((x) => x.site).sort()).toEqual(["acme", "atlas", "orion"]);
  });

  it("first ever check alerts nobody, whatever it finds", async () => {
    fetchMock.mockImplementation(() => respond(503));
    const r = await runUptimeChecks(true);
    expect(r.results.every((x) => !x.ok)).toBe(true);
    expect(r.transitions).toEqual([]);
    expect(queueMessage).not.toHaveBeenCalled();
  });

  it("up -> down opens an incident and sends exactly one text per site", async () => {
    verdicts = { acme: true, orion: true, atlas: true };
    fetchMock.mockImplementation((url: string) =>
      url.includes("acme.example") ? respond(503) : respond(200, '{"ok":true}')
    );
    const r = await runUptimeChecks(true);
    expect(r.transitions).toEqual([{ site: "acme", to: "down" }]);
    expect(queueMessage).toHaveBeenCalledTimes(1);
    expect(pushAll).toHaveBeenCalledTimes(1);
    expect(executed.some((q) => q.includes("INSERT INTO uptime_incidents"))).toBe(true);
    const text = JSON.stringify(queueMessage.mock.calls[0]);
    expect(text).toContain("acme.example.com is DOWN");
    expect(text).toContain("sms-gateway");
  });

  it("down -> down sends nothing", async () => {
    verdicts = { acme: false, orion: true, atlas: true };
    fetchMock.mockImplementation((url: string) =>
      url.includes("acme.example") ? respond(503) : respond(200, '{"ok":true}')
    );
    const r = await runUptimeChecks(true);
    expect(r.transitions).toEqual([]);
    expect(queueMessage).not.toHaveBeenCalled();
  });

  it("down -> up closes the incident and says how long it lasted", async () => {
    verdicts = { acme: false, orion: true, atlas: true };
    const r = await runUptimeChecks(true);
    expect(r.transitions).toEqual([{ site: "acme", to: "up" }]);
    expect(executed.some((q) => q.includes("UPDATE uptime_incidents"))).toBe(true);
    const text = JSON.stringify(queueMessage.mock.calls[0]);
    expect(text).toContain("is back");
    expect(text).toMatch(/Recovered after \d+ min/);
  });

  it("one failed probe is retried before it counts", async () => {
    verdicts = { acme: true, orion: true, atlas: true };
    let atlasCalls = 0;
    // Match on the table's own host rather than a literal, so moving ATLAS to
    // a real domain does not silently turn this test into a no-op.
    const atlasHost = new URL(SITES.atlas.origin).host;
    fetchMock.mockImplementation((url: string) => {
      if (url.includes(atlasHost)) {
        atlasCalls++;
        return atlasCalls === 1 ? respond(502) : respond(200);
      }
      return url.includes("/api/health") ? respond(200, '{"ok":true}') : respond(200);
    });
    const r = await runUptimeChecks(true);
    expect(atlasCalls).toBe(2);
    expect(r.results.find((x) => x.site === "atlas")?.ok).toBe(true);
    expect(r.transitions).toEqual([]);
  });

  it("a broken alert channel cannot fail the check", async () => {
    verdicts = { acme: true, orion: true, atlas: true };
    queueMessage.mockRejectedValueOnce(new Error("smtp down"));
    pushAll.mockRejectedValueOnce(new Error("vapid"));
    fetchMock.mockImplementation(() => respond(503));
    const r = await runUptimeChecks(true);
    expect(r.skipped).toBe(false);
    expect(r.transitions.length).toBe(3);
  });
});
