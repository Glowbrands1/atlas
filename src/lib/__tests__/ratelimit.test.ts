import { describe, it, expect } from "vitest";
import { AttemptLimiter, MAX_ATTEMPTS, WINDOW_MS } from "../ratelimit";

describe("AttemptLimiter", () => {
  it("allows the first MAX_ATTEMPTS and blocks the next", () => {
    const l = new AttemptLimiter();
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      expect(l.blocked("ip", 0)).toBe(false);
      l.fail("ip", 0);
    }
    expect(l.blocked("ip", 0)).toBe(true);
  });

  it("slides - the window reopens as old attempts age out", () => {
    const l = new AttemptLimiter();
    for (let i = 0; i < MAX_ATTEMPTS; i++) l.fail("ip", 0);
    expect(l.blocked("ip", WINDOW_MS - 1)).toBe(true);
    expect(l.blocked("ip", WINDOW_MS)).toBe(false);
  });

  it("keeps one key's failures away from another's", () => {
    const l = new AttemptLimiter();
    for (let i = 0; i < MAX_ATTEMPTS; i++) l.fail("attacker", 0);
    expect(l.blocked("attacker", 0)).toBe(true);
    expect(l.blocked("owner", 0)).toBe(false);
  });

  it("clears only the key that succeeded", () => {
    const l = new AttemptLimiter();
    l.fail("a", 0);
    l.fail("b", 0);
    l.succeed("a");
    expect(l.count("a", 0)).toBe(0);
    expect(l.count("b", 0)).toBe(1);
  });

  /**
   * The finding, as a test: the old code called attempts.clear() at 5,000
   * entries, so flooding it with junk keys ALSO reset the real one. Filling
   * past the cap must never unblock a key that is still inside its window.
   */
  it("evicting under pressure never unblocks a live key", () => {
    const l = new AttemptLimiter(WINDOW_MS, MAX_ATTEMPTS, 50);
    for (let i = 0; i < MAX_ATTEMPTS; i++) l.fail("victim", 0);
    expect(l.blocked("victim", 1)).toBe(true);
    for (let i = 0; i < 500; i++) l.fail("junk-" + i, 1);
    expect(l.blocked("victim", 2)).toBe(true);
    expect(l.size()).toBeLessThanOrEqual(50);
  });

  it("drops fully expired windows before it evicts anything live", () => {
    const l = new AttemptLimiter(1000, MAX_ATTEMPTS, 2);
    l.fail("old-a", 0);
    l.fail("old-b", 0);
    l.fail("fresh", 5000);
    expect(l.count("old-a", 5000)).toBe(0);
    expect(l.count("fresh", 5000)).toBe(1);
  });

  it("counts nothing for a key it has never seen", () => {
    const l = new AttemptLimiter();
    expect(l.count("stranger", 0)).toBe(0);
    expect(l.blocked("stranger", 0)).toBe(false);
    expect(l.size()).toBe(0);
  });
});
