import { describe, it, expect } from "vitest";
import {
  EL_CREDITS_PER_MINUTE,
  EL_CREDITS_PER_MINUTE_RANGE,
  EL_CREDITS_PER_MINUTE_PUBLISHED,
  elMinutes,
  elMinutesRange,
  elMinutesPublished,
} from "../voicecost";

/**
 * The bug this file exists to prevent, from s26: the handoff carried
 * "N credits = about N/1,000 agent-minutes", assuming 1,000 credits a
 * minute, when her own calls measure 440-670. At 1,000 the plan looks like
 * four minutes a day; at 550 it is closer to seven. Budgeting against the
 * wrong one changes what the Owner does, and nothing about the wrong answer looks
 * wrong.
 */

describe("elMinutes", () => {
  it("uses the MEASURED midpoint, not the vendor's flattering published rate", () => {
    expect(EL_CREDITS_PER_MINUTE).toBe(550);
    expect(elMinutes(11_000)).toBe(20);
  });

  it("s43's real balance reads about 303 minutes", () => {
    expect(elMinutes(166_915)).toBe(303);
  });

  it("is zero at zero and never negative", () => {
    expect(elMinutes(0)).toBe(0);
    expect(elMinutes(100)).toBe(0);
  });
});

describe("elMinutesRange", () => {
  it("returns FEWEST minutes first - cheaper credits buy more, so the bounds invert", () => {
    const [low, high] = elMinutesRange(66_000);
    expect(low).toBeLessThan(high);
    expect(low).toBe(Math.round(66_000 / EL_CREDITS_PER_MINUTE_RANGE[1]));
    expect(high).toBe(Math.round(66_000 / EL_CREDITS_PER_MINUTE_RANGE[0]));
  });

  it("brackets the midpoint estimate", () => {
    const [low, high] = elMinutesRange(166_915);
    expect(low).toBeLessThanOrEqual(elMinutes(166_915));
    expect(high).toBeGreaterThanOrEqual(elMinutes(166_915));
  });

  it("keeps the measured range strictly cheaper than the published rate", () => {
    for (const r of EL_CREDITS_PER_MINUTE_RANGE)
      expect(r).toBeLessThan(EL_CREDITS_PER_MINUTE_PUBLISHED);
  });
});

describe("elMinutesPublished", () => {
  it("is what ElevenLabs would claim, and is always the smaller number", () => {
    expect(elMinutesPublished(121_000)).toBe(121);
    expect(elMinutesPublished(166_915)).toBeLessThan(elMinutes(166_915));
  });
});
