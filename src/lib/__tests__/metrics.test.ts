import { describe, it, expect } from "vitest";
import { describeMemoryWindow } from "../metrics";

/**
 * a.59, item E6. The number was never wrong; what it MEANT was ambiguous,
 * and the ambiguity resolves itself silently one day without any code
 * changing. These pin both sides of that day.
 */

const W = 7;

describe("while the corpus is younger than the window", () => {
  it("says so when every memory is inside it - the state on the day E6 was filed", () => {
    const note = describeMemoryWindow({ newInWindow: 1068, total: 1068, oldestDays: 6, windowDays: W });
    expect(note).toContain("every memory on file is inside this window");
    expect(note).toContain("6 day(s) old");
  });

  it("still warns when only most of them are", () => {
    const note = describeMemoryWindow({ newInWindow: 900, total: 1000, oldestDays: 3, windowDays: W });
    expect(note).toContain("not yet a rate");
  });
});

describe("once it is older", () => {
  /**
   * The day this returns null is the day newThisWeek starts being a rate.
   * Nothing else in the code marks that transition.
   */
  it("says nothing at all, because the number now speaks for itself", () => {
    expect(describeMemoryWindow({ newInWindow: 40, total: 1068, oldestDays: 7, windowDays: W })).toBeNull();
    expect(describeMemoryWindow({ newInWindow: 40, total: 1068, oldestDays: 400, windowDays: W })).toBeNull();
  });

  it("says nothing even when the week happens to hold everything", () => {
    expect(describeMemoryWindow({ newInWindow: 12, total: 12, oldestDays: 9, windowDays: W })).toBeNull();
  });
});

describe("edges", () => {
  it("handles an empty memory table", () => {
    expect(describeMemoryWindow({ newInWindow: 0, total: 0, oldestDays: 0, windowDays: W })).toBe("no memories on file yet");
  });

  it("does not go negative or throw on nonsense", () => {
    expect(describeMemoryWindow({ newInWindow: 0, total: -1, oldestDays: 0, windowDays: W })).toBe("no memories on file yet");
  });

  it("turns off exactly at the boundary, not one day either side", () => {
    const at = (oldestDays: number) => describeMemoryWindow({ newInWindow: 5, total: 10, oldestDays, windowDays: W });
    expect(at(6)).not.toBeNull();
    expect(at(7)).toBeNull();
  });
});
