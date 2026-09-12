import { describe, it, expect } from "vitest";
import { fmtTime, fmtDay, fmtDayFull, centralDateStr, CENTRAL_TZ } from "../dates";

/**
 * a.62. dates.ts is where every user-facing time in ATLAS goes through, and it
 * had no tests. What prompted these was not a crash: asked to read a health
 * probe stamped 2026-08-21, ATLAS called the timestamp "a year ahead of today"
 * and suggested a skewed clock somewhere. The clock was fine. The <now> line
 * in her system prompt was built with fmtDay, which has no year in it, so
 * the only year she had was the one she was trained on.
 */

// A moment with no ambiguity: 2026-08-21T13:17:00Z is 8:17 AM in Central
// (CDT, UTC-5) on Friday the 21st.
const MOMENT = new Date("2026-08-21T13:17:00Z");

describe("fmtDay", () => {
  it("stays year-less, because a calendar chip does not need one", () => {
    expect(fmtDay(MOMENT)).toBe("Fri, Aug 21");
    expect(fmtDay(MOMENT)).not.toContain("2026");
  });

  it("takes an ISO string and a Date the same way", () => {
    expect(fmtDay("2026-08-21T13:17:00Z")).toBe(fmtDay(MOMENT));
  });
});

describe("fmtDayFull", () => {
  /** The whole point of a.62. */
  it("carries the year", () => {
    expect(fmtDayFull(MOMENT)).toContain("2026");
  });

  it("is fmtDay plus the year, not a different format", () => {
    expect(fmtDayFull(MOMENT).startsWith(fmtDay(MOMENT))).toBe(true);
    expect(fmtDayFull(MOMENT)).toBe("Fri, Aug 21, 2026");
  });

  it("gets the year right either side of New Year in Central terms", () => {
    // 2027-01-01T04:00:00Z is still 10 PM on 2026-12-31 in Central.
    expect(fmtDayFull(new Date("2027-01-01T04:00:00Z"))).toContain("2026");
    expect(fmtDayFull(new Date("2027-01-01T07:00:00Z"))).toContain("2027");
  });
});

describe("everything is Central, not the server", () => {
  it("renders the hour in Central", () => {
    expect(fmtTime(MOMENT)).toBe("8:17 AM");
  });

  /**
   * The failure this guards: a server in UTC calling it midnight while it is
   * still the previous evening for the Owner.
   */
  it("puts a late-evening Central moment on the Central day, not the UTC one", () => {
    const lateEvening = new Date("2026-08-22T02:30:00Z"); // 9:30 PM Aug 21 CDT
    expect(fmtDay(lateEvening)).toBe("Fri, Aug 21");
    expect(centralDateStr(lateEvening)).toBe("2026-08-21");
  });

  it("handles standard time as well as daylight time", () => {
    // 2026-12-15T14:00:00Z is 8:00 AM CST (UTC-6).
    expect(fmtTime(new Date("2026-12-15T14:00:00Z"))).toBe("8:00 AM");
  });

  it("names the zone once, and everything uses it", () => {
    expect(CENTRAL_TZ).toBe("America/Chicago");
  });
});
