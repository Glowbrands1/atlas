import { describe, expect, it } from "vitest";

import { CHECKED_ON, RECHECKED, TOKEN_PRICES } from "../pricing";
import {
  MONEY_ROWS,
  STALE_AFTER_DAYS,
  mergeSaved,
  monthlyTotal,
  priceAgeDays,
  priceFor,
  pricesAreStale,
  type MoneyRow,
} from "../subscriptions";

const DAY = 86_400_000;
const CHECKED_MS = Date.parse(CHECKED_ON + "T00:00:00Z");

describe("MONEY_ROWS", () => {
  it("gives every row a unique id", () => {
    const ids = MONEY_ROWS.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("has a row for every provider ATLAS can bill against", () => {
    // The anti-rot guarantee. Add a seventh brain without telling the money
    // tab and this fails, instead of quietly showing a short list.
    const billable = Object.keys(TOKEN_PRICES).filter((k) => k !== "stub");
    const covered = MONEY_ROWS.map((r) => r.priceKey).filter(Boolean);
    for (const key of billable) expect(covered).toContain(key);
  });

  it("points every priceKey at a real price", () => {
    for (const row of MONEY_ROWS) {
      if (!row.priceKey) continue;
      expect(priceFor(row)).toBeDefined();
    }
  });

  it("never calls a paid provider free", () => {
    // the Owner's complaint, encoded: Gemini stopped being free and this tab went
    // on saying otherwise.
    for (const row of MONEY_ROWS) {
      if (row.kind !== "free") continue;
      expect(TOKEN_PRICES[row.id]).toBeUndefined();
      expect(row.priceKey).toBeUndefined();
      expect(row.price).toBe(0);
    }
  });

  it("bills ElevenLabs monthly, not by token", () => {
    const el = MONEY_ROWS.find((r) => r.id === "elevenlabs");
    expect(el).toBeDefined();
    expect(el?.kind).toBe("subscription");
    expect(el?.cycle).toBe("month");
    expect(typeof el?.price).toBe("number");
    expect(el?.price).toBeGreaterThan(0);
  });

  it("does not invent a monthly figure for metered rows", () => {
    for (const row of MONEY_ROWS) {
      if (row.kind === "metered") expect(row.price).toBeNull();
    }
  });
});

describe("monthlyTotal", () => {
  it("is zero with nothing on the list", () => {
    expect(monthlyTotal([])).toBe(0);
  });

  it("adds only the rows carrying a real number", () => {
    const rows = [
      { price: 22 },
      { price: null },
      { price: 8 },
      { price: 0 },
    ] as unknown as MoneyRow[];
    expect(monthlyTotal(rows)).toBe(30);
  });

  it("counts the shipped defaults", () => {
    // One fixed commitment today. If that changes the number changes here
    // first, which is the point.
    expect(monthlyTotal(MONEY_ROWS)).toBe(22);
  });
});

describe("mergeSaved", () => {
  it("falls back to the defaults when nothing is saved", () => {
    expect(mergeSaved(MONEY_ROWS, undefined)).toEqual(MONEY_ROWS);
    expect(mergeSaved(MONEY_ROWS, null)).toEqual(MONEY_ROWS);
    expect(mergeSaved(MONEY_ROWS, [])).toEqual(MONEY_ROWS);
  });

  it("lets a saved edit win field by field", () => {
    const merged = mergeSaved(MONEY_ROWS, [{ id: "elevenlabs", price: 99 }]);
    const el = merged.find((r) => r.id === "elevenlabs");
    expect(el?.price).toBe(99);
    // Untouched fields survive the merge.
    expect(el?.service).toBe("ElevenLabs");
    expect(el?.kind).toBe("subscription");
  });

  it("still shows a service the saved copy never heard of", () => {
    // This is what was broken: a saved blob from before Gemini cost money
    // used to hide Gemini entirely.
    const merged = mergeSaved(MONEY_ROWS, [{ id: "elevenlabs", price: 22 }]);
    expect(merged.map((r) => r.id)).toContain("gemini");
    expect(merged).toHaveLength(MONEY_ROWS.length);
  });

  it("keeps a row the Owner added themselves", () => {
    const merged = mergeSaved(MONEY_ROWS, [
      { id: "figma", service: "Figma", price: 15 },
    ]);
    expect(merged).toHaveLength(MONEY_ROWS.length + 1);
    expect(merged[merged.length - 1].id).toBe("figma");
  });
});

describe("price freshness", () => {
  it("reads zero days old on the day it was checked", () => {
    expect(priceAgeDays(CHECKED_MS)).toBe(0);
  });

  it("counts whole days forward", () => {
    expect(priceAgeDays(CHECKED_MS + 3 * DAY)).toBe(3);
    expect(priceAgeDays(CHECKED_MS + 30 * DAY)).toBe(30);
  });

  it("does not go negative if a clock runs behind", () => {
    expect(priceAgeDays(CHECKED_MS - 5 * DAY)).toBeGreaterThanOrEqual(0);
  });

  it("turns stale only after the cutoff", () => {
    expect(pricesAreStale(CHECKED_MS)).toBe(false);
    expect(pricesAreStale(CHECKED_MS + (STALE_AFTER_DAYS - 1) * DAY)).toBe(false);
    expect(pricesAreStale(CHECKED_MS + (STALE_AFTER_DAYS + 1) * DAY)).toBe(true);
  });

  it("stamps a checked-on date that actually parses", () => {
    expect(CHECKED_ON).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Number.isNaN(CHECKED_MS)).toBe(false);
  });

  it("only re-checks providers it has prices for", () => {
    for (const key of Object.keys(RECHECKED)) {
      expect(TOKEN_PRICES[key]).toBeDefined();
    }
  });

  it("never backdates a re-check before the base check", () => {
    for (const day of Object.values(RECHECKED)) {
      expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Date.parse(day + "T00:00:00Z")).toBeGreaterThanOrEqual(CHECKED_MS);
    }
  });
});
