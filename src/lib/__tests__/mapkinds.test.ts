import { describe, it, expect } from "vitest";
import { KIND, KIND_ORDER, MAP_BACKGROUND } from "../mapkinds";

/**
 * a.60, item E4 - the half of the fix that is not about contrast.
 *
 * E4 was filed as "the legend encodes 9 categories by colour alone". The
 * legend does not: every swatch has its word beside it. The MAP did - a
 * node's kind was carried by hue and nothing else. WCAG 1.4.1 is about
 * whether the information survives without colour, not whether the key does.
 */

describe("every kind carries something that is not a colour", () => {
  it("has a plain-word name, used by the legend and the node title", () => {
    for (const k of KIND_ORDER) expect(KIND[k].word.length, k).toBeGreaterThan(1);
  });

  /**
   * Two kinds sharing a word would make the legend a lie, and the node
   * titles ambiguous in exactly the case the titles exist for.
   */
  it("gives no two kinds the same word", () => {
    const words = KIND_ORDER.map((k) => KIND[k].word);
    expect(new Set(words).size).toBe(words.length);
  });

  it("names the kind rather than the colour", () => {
    const colours = ["green", "teal", "blue", "purple", "amber", "grey", "gray", "red", "orange"];
    for (const k of KIND_ORDER)
      for (const c of colours)
        expect(KIND[k].word.toLowerCase(), k).not.toContain(c);
  });

  it("has a dash pattern, and no two kinds share one", () => {
    const patterns = KIND_ORDER.map((k) => KIND[k].pattern);
    expect(new Set(patterns).size).toBe(patterns.length);
  });

  it("writes those patterns as something SVG will accept", () => {
    for (const k of KIND_ORDER) {
      const p = KIND[k].pattern;
      if (p === "") continue;
      expect(p, k).toMatch(/^\d+(\.\d+)?( \d+(\.\d+)?)*$/);
      expect(p.split(" ").length, k + " needs at least a dash and a gap").toBeGreaterThan(1);
    }
  });

  it("gives exactly one kind the unbroken bar", () => {
    expect(KIND_ORDER.filter((k) => KIND[k].pattern === "")).toEqual(["root"]);
  });

  it("still gives every kind its colours", () => {
    for (const k of KIND_ORDER)
      for (const field of ["fill", "stroke", "text"] as const)
        expect(KIND[k][field], k + "." + field).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("measures itself against a background it states out loud", () => {
    expect(MAP_BACKGROUND).toBe("#09090b");
  });
});
