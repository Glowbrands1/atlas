import { describe, it, expect } from "vitest";
import { parseMemoryPatch, needsReembed, MAX_MEMORY_CHARS } from "../memorypatch";

/**
 * a.65, item E8. The sweep that prompted this found two memories a year
 * behind reality and no way at all to fix them: the Memory page is a
 * browser, /api/memories was GET only, and no tool touches a stored memory.
 */

const ok = (body: unknown) => {
  const r = parseMemoryPatch(body);
  expect(r.issues, JSON.stringify(body)).toEqual([]);
  expect(r.ok).toBe(true);
  return r.patch!;
};
const bad = (body: unknown) => {
  const r = parseMemoryPatch(body);
  expect(r.ok, JSON.stringify(body)).toBe(false);
  return r.issues;
};

describe("what it accepts", () => {
  it("takes a correction", () => {
    expect(ok({ id: 1066, content: "Halvorsen ... on Aug 20, 2026." })).toEqual({
      id: 1066,
      content: "Halvorsen ... on Aug 20, 2026.",
    });
  });

  it("takes a retirement", () => {
    expect(ok({ id: 7, active: false })).toEqual({ id: 7, active: false });
  });

  it("takes both at once", () => {
    expect(ok({ id: 7, content: "fixed", active: true })).toEqual({ id: 7, content: "fixed", active: true });
  });

  it("takes a numeric string id, because forms send strings", () => {
    expect(ok({ id: "1066", active: false }).id).toBe(1066);
  });

  it("takes the strings true and false for active", () => {
    expect(ok({ id: 1, active: "false" }).active).toBe(false);
    expect(ok({ id: 1, active: "true" }).active).toBe(true);
  });

  it("trims the replacement text", () => {
    expect(ok({ id: 1, content: "  spaced  " }).content).toBe("spaced");
  });

  it("ignores nulls rather than treating them as a change", () => {
    expect(ok({ id: 1, content: null, active: false })).toEqual({ id: 1, active: false });
  });
});

describe("what it refuses", () => {
  it("refuses a body that is not an object", () => {
    for (const b of [null, undefined, "x", 5, []]) expect(bad(b).length).toBeGreaterThan(0);
  });

  it("refuses a missing or unusable id", () => {
    for (const b of [{ content: "x" }, { id: 0, content: "x" }, { id: -3, content: "x" }, { id: "abc", content: "x" }])
      expect(bad(b).join(" ")).toContain("id");
  });

  /**
   * Blanking a memory is a deletion wearing an edit's clothes. If it is
   * wrong, retire it and keep the record of having believed it.
   */
  it("refuses to blank a memory, and says what to do instead", () => {
    expect(bad({ id: 1, content: "   " }).join(" ")).toContain("active:false");
    expect(bad({ id: 1, content: "" }).join(" ")).toContain("active:false");
  });

  it("refuses a memory longer than the cap", () => {
    expect(bad({ id: 1, content: "x".repeat(MAX_MEMORY_CHARS + 1) }).join(" ")).toContain("longer than");
    expect(parseMemoryPatch({ id: 1, content: "x".repeat(MAX_MEMORY_CHARS) }).ok).toBe(true);
  });

  it("refuses a request that changes nothing", () => {
    expect(bad({ id: 5 }).join(" ")).toContain("nothing to change");
  });

  it("refuses a non-boolean active", () => {
    expect(bad({ id: 1, active: "yes" }).join(" ")).toContain("active");
    expect(bad({ id: 1, active: 1 }).join(" ")).toContain("active");
  });

  it("refuses wrong types rather than coercing them", () => {
    expect(bad({ id: 1, content: 2026 }).join(" ")).toContain("string");
  });

  it("reports every problem at once", () => {
    expect(bad({ id: 0, content: "", active: "maybe" }).length).toBe(3);
  });
});

describe("needsReembed", () => {
  /**
   * Retrieval matches the vector, not the text. Getting this backwards is
   * silent: the page would show the correction while ATLAS still recalled the
   * sentence it replaced.
   */
  it("is true whenever the text moves", () => {
    expect(needsReembed({ id: 1, content: "new" })).toBe(true);
    expect(needsReembed({ id: 1, content: "new", active: false })).toBe(true);
  });

  it("is false for a retirement alone", () => {
    expect(needsReembed({ id: 1, active: false })).toBe(false);
  });
});
