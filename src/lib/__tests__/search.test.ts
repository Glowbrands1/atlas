import { describe, it, expect } from "vitest";
import { buildSearchQuery } from "../search";

/**
 * a.86 - the two ways a search can silently lie: an empty query that
 * matches everything, and a token that reaches to_tsquery with syntax in it.
 */
describe("buildSearchQuery", () => {
  it("searches nothing when nothing searchable was typed", () => {
    for (const raw of ["", "   ", "a", "?", "a b c", "!!!"])
      expect(buildSearchQuery(raw).ts, JSON.stringify(raw)).toBeNull();
  });
  it("prefix-matches every token and ANDs them", () => {
    expect(buildSearchQuery("Dentist Tuesday").ts).toBe("dentist:* & tuesday:*");
    expect(buildSearchQuery("dent tue").tokens).toEqual(["dent", "tue"]);
  });
  it("never lets tsquery syntax through", () => {
    const q = buildSearchQuery("foo:* | bar & (baz) <-> 'qux' !x");
    expect(q.ts).toBe("foo:* & bar:* & baz:* & qux:*");
    expect(q.ts).not.toMatch(/[|()'<>!]/);
  });
  it("caps the token count so a pasted paragraph cannot build a monster", () => {
    const q = buildSearchQuery(Array.from({ length: 40 }, (_, i) => "word" + i).join(" "));
    expect(q.tokens.length).toBe(12);
  });
});
