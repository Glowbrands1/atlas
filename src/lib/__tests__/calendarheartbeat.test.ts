import { describe, it, expect } from "vitest";
import {
  SYNC_MIN_GAP_MS,
  HEARTBEAT_MS,
  shouldOfferSync,
  isWithinGap,
} from "../calendarheartbeat";

/**
 * a.67. The Owner reported that ATLAS's calendar "does not update unless asked". The
 * heartbeat that was supposed to prevent that was built in a.18, worked, and
 * was mounted on the calendar page only - so every other surface, including
 * the chat where they ask about their day, never synced at all.
 */

describe("the two clocks", () => {
  /**
   * The client must offer more often than the server will act, or a change
   * can sit unseen for nearly two windows instead of one.
   */
  it("ticks faster than the server is willing to act", () => {
    expect(HEARTBEAT_MS).toBeLessThan(SYNC_MIN_GAP_MS);
  });

  it("keeps both out of the range where they would hammer Google", () => {
    expect(HEARTBEAT_MS).toBeGreaterThanOrEqual(30_000);
    expect(SYNC_MIN_GAP_MS).toBeGreaterThanOrEqual(60_000);
  });
});

describe("shouldOfferSync", () => {
  it("runs for a visible tab", () => {
    expect(shouldOfferSync("visible", false)).toBe(true);
  });

  /** A background tab is not somebody looking at a calendar. */
  it("does not run for a hidden or prerendering tab", () => {
    expect(shouldOfferSync("hidden", false)).toBe(false);
    expect(shouldOfferSync("prerender", false)).toBe(false);
  });

  it("does not run after teardown, even if the tab is visible", () => {
    expect(shouldOfferSync("visible", true)).toBe(false);
  });
});

describe("isWithinGap", () => {
  const now = 1_800_000_000_000;

  it("skips a sync that just happened", () => {
    expect(isWithinGap(now - 1_000, now)).toBe(true);
    expect(isWithinGap(now - (SYNC_MIN_GAP_MS - 1), now)).toBe(true);
  });

  it("allows one once the window has passed", () => {
    expect(isWithinGap(now - SYNC_MIN_GAP_MS, now)).toBe(false);
    expect(isWithinGap(now - 10 * SYNC_MIN_GAP_MS, now)).toBe(false);
  });

  /**
   * The one that would be silent: a never-synced account reads 0, and if 0
   * counted as "recent" the very first sync would be skipped forever and
   * nothing would ever populate.
   */
  it("never treats a never-synced account as recent", () => {
    expect(isWithinGap(0, now)).toBe(false);
  });

  it("does not block on a timestamp from the future", () => {
    // Clock skew between instances should not wedge the sync permanently;
    // it may skip once, and the next tick a minute later gets through.
    expect(isWithinGap(now + 5_000, now)).toBe(true);
    expect(isWithinGap(now + 5_000, now + SYNC_MIN_GAP_MS + 6_000)).toBe(false);
  });

  it("takes an explicit gap for callers that want a different window", () => {
    expect(isWithinGap(now - 5_000, now, 10_000)).toBe(true);
    expect(isWithinGap(now - 5_000, now, 1_000)).toBe(false);
  });
});
