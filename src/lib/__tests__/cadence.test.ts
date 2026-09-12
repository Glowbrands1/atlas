import { describe, it, expect } from "vitest";
import { cadenceWeekday, isDue, automationOverdue } from "../cadence";

/**
 * The Sunday brief (a.119) is a scheduled prompt whose cadence names a
 * weekday. These pin the pulse's due-ness rules: pinned to the Central
 * weekday, once a day at most, and no false positives from words that merely
 * start with a day's abbreviation. The older daily / weekly / monthly rules
 * moved here from the route unchanged, so they are pinned too.
 */

// 2026-09-06 is a Sunday. 11:00 UTC is 6:00 AM Central (CDT) - the pulse hour.
const SUNDAY_PULSE = new Date("2026-09-06T11:00:00Z");
const MONDAY_PULSE = new Date("2026-09-07T11:00:00Z");
const NEXT_SUNDAY = new Date("2026-09-13T11:00:00Z");

describe("cadenceWeekday", () => {
  it("reads full names and 3-letter forms", () => {
    expect(cadenceWeekday("every Sunday")).toBe("sunday");
    expect(cadenceWeekday("weekly on fri")).toBe("friday");
    expect(cadenceWeekday("Sat mornings")).toBe("saturday");
  });

  it("is not fooled by words that start like a weekday", () => {
    expect(cadenceWeekday("monthly")).toBeNull(); // not Monday
    expect(cadenceWeekday("daily at sunrise")).toBeNull(); // not Sunday
    expect(cadenceWeekday("weekly")).toBeNull();
    expect(cadenceWeekday("daily")).toBeNull();
  });
});

describe("isDue - weekday cadence", () => {
  it("is due on that Central weekday when it has never run", () => {
    expect(isDue("every Sunday", null, SUNDAY_PULSE)).toBe(true);
  });

  it("is not due on any other day, even if it has never run", () => {
    expect(isDue("every Sunday", null, MONDAY_PULSE)).toBe(false);
  });

  it("runs at most once on its day", () => {
    const ranEarlierToday = new Date("2026-09-06T11:00:05Z");
    expect(isDue("every Sunday", ranEarlierToday, new Date("2026-09-06T18:00:00Z"))).toBe(false);
  });

  it("is due again the following week", () => {
    expect(isDue("every Sunday", SUNDAY_PULSE, NEXT_SUNDAY)).toBe(true);
  });

  it("uses the Central date, not UTC: late Saturday night Central is still Saturday", () => {
    // 04:00 UTC Sunday is 11 PM Saturday in Central.
    expect(isDue("every Sunday", null, new Date("2026-09-06T04:00:00Z"))).toBe(false);
  });
});

describe("automationOverdue - Dave's staleness question, cadence-aware", () => {
  const h = (n: number) => new Date(SUNDAY_PULSE.getTime() + n * 3_600_000);
  const d = (n: number) => h(24 * n);

  it("a Sunday brief seeded today and never run is not stale (the a.119 false positive)", () => {
    expect(automationOverdue("every Sunday", null, SUNDAY_PULSE, h(9))).toBe(false);
    expect(automationOverdue("every Sunday", null, SUNDAY_PULSE, d(6))).toBe(false);
  });

  it("a weekly or weekday prompt is stale only once a whole cycle has been missed", () => {
    expect(automationOverdue("every Sunday", SUNDAY_PULSE, SUNDAY_PULSE, d(7))).toBe(false);
    expect(automationOverdue("every Sunday", SUNDAY_PULSE, SUNDAY_PULSE, d(9))).toBe(true);
    expect(automationOverdue("weekly", SUNDAY_PULSE, SUNDAY_PULSE, d(9))).toBe(true);
  });

  it("daily keeps the old 48h bar; monthly gets 32 days", () => {
    expect(automationOverdue("daily", SUNDAY_PULSE, SUNDAY_PULSE, h(20))).toBe(false);
    expect(automationOverdue("daily", SUNDAY_PULSE, SUNDAY_PULSE, h(49))).toBe(true);
    expect(automationOverdue("monthly", SUNDAY_PULSE, SUNDAY_PULSE, d(20))).toBe(false);
    expect(automationOverdue("monthly", SUNDAY_PULSE, SUNDAY_PULSE, d(33))).toBe(true);
  });

  it("with no run and no creation date there is nothing to judge from - call it stale", () => {
    expect(automationOverdue("daily", null, null, SUNDAY_PULSE)).toBe(true);
  });
});

describe("isDue - the older rules, unchanged", () => {
  it("anything unrun is due (daily / weekly / monthly)", () => {
    expect(isDue("daily", null, MONDAY_PULSE)).toBe(true);
    expect(isDue("weekly", null, MONDAY_PULSE)).toBe(true);
    expect(isDue("monthly", null, MONDAY_PULSE)).toBe(true);
  });

  it("daily is due once the Central date changes", () => {
    expect(isDue("daily", SUNDAY_PULSE, new Date("2026-09-06T23:00:00Z"))).toBe(false);
    expect(isDue("daily", SUNDAY_PULSE, MONDAY_PULSE)).toBe(true);
  });

  it("weekly waits 6.5 days; monthly waits 27", () => {
    expect(isDue("weekly", SUNDAY_PULSE, new Date("2026-09-12T11:00:00Z"))).toBe(false);
    expect(isDue("weekly", SUNDAY_PULSE, NEXT_SUNDAY)).toBe(true);
    expect(isDue("monthly", SUNDAY_PULSE, new Date("2026-09-30T11:00:00Z")))
      .toBe(false);
    expect(isDue("monthly", SUNDAY_PULSE, new Date("2026-10-04T11:00:00Z"))).toBe(true);
  });
});
