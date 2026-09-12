import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * a.73 - tests for what a.71 actually shipped.
 *
 * The 15 gates are project-wide and none of them executes this module, so
 * a.71 went out on a type-check and three live probes. "A passing gate suite
 * is not coverage of what you shipped" is a lesson this project paid for in
 * s42; this is the other half of it.
 *
 * Four claims are made in a.71's comments and every one of them is a claim
 * about behaviour, so every one of them is tested here: the 90-second guard
 * holds, the guard is read from the DATABASE and not from module state,
 * concurrent callers share ONE Google round-trip, and a database that cannot
 * answer must never block the sync it is guarding.
 */

const rows = vi.fn();
const syncAllGoogleAccounts = vi.fn();

vi.mock("@/db", () => ({
  db: { select: () => ({ from: () => rows() }) },
  googleAccounts: { lastSyncedAt: "last_synced_at" },
}));
vi.mock("@/lib/google", () => ({
  syncAllGoogleAccounts: () => syncAllGoogleAccounts(),
}));

const account = (over: Record<string, unknown> = {}) => ({
  ok: true, account: "owner@example.com", events: 10, added: 1, updated: 2, removed: 3, ...over,
});

/** A fresh module each time: inFlight and the guard are module state. */
async function fresh() {
  vi.resetModules();
  return import("../calendar-refresh");
}

beforeEach(() => {
  rows.mockReset();
  syncAllGoogleAccounts.mockReset();
  rows.mockResolvedValue([]);
  syncAllGoogleAccounts.mockResolvedValue([account()]);
});

afterEach(() => vi.useRealTimers());

describe("the 90-second guard", () => {
  it("syncs when nothing has ever synced", async () => {
    // A never-synced account must not look "recent", or the FIRST sync would
    // be skipped and nothing would ever populate.
    rows.mockResolvedValue([{ at: null }]);
    const { guardedGoogleRefresh } = await fresh();
    const s = await guardedGoogleRefresh();
    expect(s.skipped).toBeUndefined();
    expect(syncAllGoogleAccounts).toHaveBeenCalledTimes(1);
  });

  it("skips, and does not touch Google, inside the window", async () => {
    rows.mockResolvedValue([{ at: new Date(Date.now() - 5_000).toISOString() }]);
    const { guardedGoogleRefresh } = await fresh();
    const s = await guardedGoogleRefresh();
    expect(s.skipped).toBe(true);
    expect(s.changed).toBe(0);
    expect(syncAllGoogleAccounts).not.toHaveBeenCalled();
  });

  it("syncs again once the window has passed", async () => {
    rows.mockResolvedValue([{ at: new Date(Date.now() - 91_000).toISOString() }]);
    const { guardedGoogleRefresh } = await fresh();
    expect((await guardedGoogleRefresh()).skipped).toBeUndefined();
    expect(syncAllGoogleAccounts).toHaveBeenCalledTimes(1);
  });

  it("takes the NEWEST sync across accounts, not the first row", async () => {
    // One stale account must not drag the whole guard open.
    rows.mockResolvedValue([
      { at: new Date(Date.now() - 600_000).toISOString() },
      { at: new Date(Date.now() - 1_000).toISOString() },
    ]);
    const { guardedGoogleRefresh } = await fresh();
    expect((await guardedGoogleRefresh()).skipped).toBe(true);
  });

  it("force skips the guard entirely", async () => {
    rows.mockResolvedValue([{ at: new Date().toISOString() }]);
    const { guardedGoogleRefresh } = await fresh();
    const s = await guardedGoogleRefresh(true);
    expect(s.skipped).toBeUndefined();
    expect(syncAllGoogleAccounts).toHaveBeenCalledTimes(1);
    expect(rows).not.toHaveBeenCalled(); // it does not even ask
  });

  it("never lets a broken database block the sync it is guarding", async () => {
    // The guard reads from Postgres. If Postgres cannot answer, the wrong
    // answer is "therefore do not sync".
    rows.mockRejectedValue(new Error("connection terminated"));
    const { guardedGoogleRefresh } = await fresh();
    const s = await guardedGoogleRefresh();
    expect(s.skipped).toBeUndefined();
    expect(syncAllGoogleAccounts).toHaveBeenCalledTimes(1);
  });
});

describe("concurrent callers", () => {
  it("share ONE Google round-trip", async () => {
    // The documented promise of the in-flight share. Without it, the calendar
    // page, the chat shell and the uptime pinger arriving together would make
    // three round-trips out of one window.
    let release: (v: unknown) => void = () => {};
    syncAllGoogleAccounts.mockImplementation(
      () => new Promise((res) => { release = res; })
    );
    const { guardedGoogleRefresh } = await fresh();
    const a = guardedGoogleRefresh(true);
    const b = guardedGoogleRefresh(true);
    const c = guardedGoogleRefresh(true);
    release([account()]);
    const [ra, rb, rc] = await Promise.all([a, b, c]);
    expect(syncAllGoogleAccounts).toHaveBeenCalledTimes(1);
    expect(ra).toBe(rb);
    expect(rb).toBe(rc);
  });

  it("starts a new sync after the previous one settles", async () => {
    const { guardedGoogleRefresh } = await fresh();
    await guardedGoogleRefresh(true);
    await guardedGoogleRefresh(true);
    expect(syncAllGoogleAccounts).toHaveBeenCalledTimes(2);
  });

  it("does not wedge for ever when a sync rejects", async () => {
    // .finally() clears inFlight on the failure path too, or one bad sync
    // would poison every later caller with the same rejected promise.
    syncAllGoogleAccounts.mockRejectedValueOnce(new Error("google 503"));
    const { guardedGoogleRefresh } = await fresh();
    await expect(guardedGoogleRefresh(true)).rejects.toThrow("google 503");
    syncAllGoogleAccounts.mockResolvedValue([account()]);
    await expect(guardedGoogleRefresh(true)).resolves.toMatchObject({ ok: true });
  });
});

describe("the summary", () => {
  it("adds up the counts across accounts and derives changed", async () => {
    syncAllGoogleAccounts.mockResolvedValue([
      account({ events: 10, added: 1, updated: 2, removed: 3 }),
      account({ events: 5, added: 4, updated: 0, removed: 1 }),
    ]);
    const { guardedGoogleRefresh } = await fresh();
    const s = await guardedGoogleRefresh(true);
    expect(s).toMatchObject({ accounts: 2, events: 15, added: 5, updated: 2, removed: 4 });
    expect(s.changed).toBe(s.added + s.updated + s.removed);
    expect(s.changed).toBe(11);
  });

  it("is not ok, and names the account, when one account fails", async () => {
    syncAllGoogleAccounts.mockResolvedValue([
      account(),
      account({ ok: false, account: "work@example.com", error: "invalid_grant" }),
    ]);
    const { guardedGoogleRefresh } = await fresh();
    const s = await guardedGoogleRefresh(true);
    expect(s.ok).toBe(false);
    expect(s.errors).toEqual(["work@example.com: invalid_grant"]);
  });

  it("is ok with no accounts connected at all", async () => {
    syncAllGoogleAccounts.mockResolvedValue([]);
    const { guardedGoogleRefresh } = await fresh();
    const s = await guardedGoogleRefresh(true);
    expect(s).toMatchObject({ ok: true, accounts: 0, changed: 0, errors: [] });
  });

  it("stamps a parseable time", async () => {
    const { guardedGoogleRefresh } = await fresh();
    const s = await guardedGoogleRefresh(true);
    expect(Number.isNaN(Date.parse(s.at))).toBe(false);
  });

  it("reports the LAST sync time when it skips, not the current time", async () => {
    // Otherwise a skipped answer looks like a fresh one to anybody reading it.
    const last = new Date(Date.now() - 10_000).toISOString();
    rows.mockResolvedValue([{ at: last }]);
    const { guardedGoogleRefresh } = await fresh();
    expect((await guardedGoogleRefresh()).at).toBe(last);
  });
});
