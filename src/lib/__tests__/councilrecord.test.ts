import { describe, it, expect } from "vitest";
import {
  classifyDa,
  daSkipReason,
  daWasLate,
  isComplete,
  summarise,
  DA_PREFIX,
  DA_LATE_PREFIX,
  DA_SKIP_PREFIX,
  DA_SPEAKER,
  type TurnLike,
} from "../councilrecord";

/**
 * a.64, items E9 and E10. Written from the real sessions that exposed both:
 * 29 (synthesis, no DA row at all), 31 and 32 (advisor turns, no synthesis),
 * 30/33/34 (objections), 28 (the only concur in the trial so far).
 */

const advisor = (speaker: string): TurnLike => ({ speaker, role: "advisor", content: "position", ok: true });
const synthesis: TurnLike = { speaker: "atlas", role: "synthesis", content: "the answer", ok: true };
const da = (content: string, ok = true): TurnLike => ({ speaker: DA_SPEAKER, role: "advisor", content, ok });

const FIVE = ["openai", "xai", "gemini", "deepseek", "mistral"].map(advisor);

describe("classifyDa", () => {
  it("reads a concur", () => {
    expect(classifyDa([...FIVE, synthesis, da(DA_PREFIX + "STEELMAN: ...\n\nCONCUR: the case holds.")])).toBe("concur");
  });

  it("reads an objection", () => {
    expect(classifyDa([...FIVE, synthesis, da(DA_PREFIX + "STEELMAN: ...\n\nOBJECTION 1 | material | ...")])).toBe("objected");
  });

  /**
   * The bug this pins: a rebuttal further down the same text says CONCUR
   * long after the ruling opened with OBJECTION 1. Checking CONCUR first
   * reversed a real verdict once.
   */
  it("does not let a later CONCUR overturn an OBJECTION above it", () => {
    const text = DA_PREFIX + "OBJECTION 1 | material | the gate is unproven\n\n1 | reject | I CONCUR with the council here after all";
    expect(classifyDa([...FIVE, synthesis, da(text)])).toBe("objected");
  });

  /** Session 29: the round finished, the DA never spoke, nothing said so. */
  it("calls a session with no DA row 'absent', not 'skipped'", () => {
    expect(classifyDa([...FIVE, synthesis])).toBe("absent");
  });

  it("calls a recorded non-ruling 'skipped'", () => {
    expect(classifyDa([...FIVE, synthesis, da(DA_SKIP_PREFIX + "timeout at 15s", false)])).toBe("skipped");
  });

  /**
   * The outer race can abandon the phase, record the timeout, and then have
   * the call finish anyway. Both rows are true; the ruling is the outcome.
   */
  it("lets a late ruling outrank the skip recorded before it", () => {
    const turns = [
      ...FIVE,
      synthesis,
      da(DA_SKIP_PREFIX + "timeout at 15s", false),
      da(DA_LATE_PREFIX + DA_PREFIX + "CONCUR: fine."),
    ];
    expect(classifyDa(turns)).toBe("concur");
    expect(daWasLate(turns)).toBe(true);
  });

  it("treats a ruling it cannot parse as an objection rather than a concur", () => {
    expect(classifyDa([synthesis, da(DA_PREFIX + "...the model wandered off...")])).toBe("objected");
  });
});

describe("daSkipReason", () => {
  it("gives back the reason the phase did not rule", () => {
    expect(daSkipReason([da(DA_SKIP_PREFIX + "gemini unavailable — 503", false)])).toBe("gemini unavailable — 503");
  });

  it("is null when the DA actually ruled", () => {
    expect(daSkipReason([da(DA_PREFIX + "CONCUR: yes")])).toBeNull();
  });

  it("is null when there is no DA row at all", () => {
    expect(daSkipReason([...FIVE, synthesis])).toBeNull();
  });

  it("does not return an empty string for a reasonless skip", () => {
    expect(daSkipReason([da(DA_SKIP_PREFIX, false)])).toBeNull();
  });
});

describe("isComplete", () => {
  /** Sessions 31 and 32: advisor turns, killed before synthesis. */
  it("is false for a round that died before its synthesis", () => {
    expect(isComplete(FIVE)).toBe(false);
  });

  it("is true once a synthesis is on the record", () => {
    expect(isComplete([...FIVE, synthesis])).toBe(true);
  });

  it("does not count a synthesis that failed", () => {
    expect(isComplete([...FIVE, { ...synthesis, ok: false }])).toBe(false);
  });

  it("is false for an empty session", () => {
    expect(isComplete([])).toBe(false);
  });
});

describe("summarise", () => {
  it("describes a healthy objected round", () => {
    const turns = [...FIVE, synthesis, da(DA_PREFIX + "OBJECTION 1 | fatal | no")];
    expect(summarise(turns)).toEqual({
      complete: true,
      da: "objected",
      daReason: null,
      daLate: false,
      advisors: 5,
    });
  });

  it("describes session 29 as it actually was", () => {
    expect(summarise([...FIVE, synthesis])).toMatchObject({ complete: true, da: "absent", advisors: 5 });
  });

  it("describes session 31 as it actually was", () => {
    expect(summarise(FIVE)).toMatchObject({ complete: false, da: "absent", advisors: 5 });
  });

  /** The DA is not one of the five seats and must not be counted as one. */
  it("does not count the Devil's Advocate as an advisor seat", () => {
    expect(summarise([...FIVE, synthesis, da(DA_PREFIX + "CONCUR: ok")]).advisors).toBe(5);
  });
});
