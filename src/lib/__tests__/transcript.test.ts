import { describe, it, expect } from "vitest";
import {
  keptCount,
  windowStart,
  trimHistory,
  renderSummary,
  TEXT_WINDOW,
  VOICE_WINDOW,
  type WindowPolicy,
} from "../transcript";

/**
 * a.85 - the window arithmetic is the whole point, so the properties are
 * pinned rather than the examples: the start must only move every `step`
 * messages, and between moves it must not move at all.
 */
describe("keptCount / windowStart", () => {
  const P: WindowPolicy = { min: 20, step: 10, perMessage: 6000 };

  it("keeps everything until the conversation is longer than min", () => {
    for (let n = 0; n <= 20; n++) expect(keptCount(n, P)).toBe(n);
    expect(windowStart(20, P)).toBe(0);
  });

  it("the window start moves only every `step` messages", () => {
    let moves = 0;
    let last = windowStart(21, P);
    for (let n = 22; n <= 200; n++) {
      const s = windowStart(n, P);
      expect(s).toBeGreaterThanOrEqual(last);
      if (s !== last) {
        moves++;
        expect(s - last).toBe(P.step);
      }
      last = s;
    }
    // 21..200 crosses 17 block boundaries (30,40,...,190) plus none at 200? 200-20=180 -> /10 = 18 -> start 180; 21 -> start 0.
    expect(moves).toBe(18);
  });

  it("never sends fewer than min and never min+step or more", () => {
    for (let n = 21; n <= 500; n++) {
      const k = keptCount(n, P);
      expect(k).toBeGreaterThanOrEqual(P.min);
      expect(k).toBeLessThan(P.min + P.step);
    }
  });

  it("the old behaviour (a constant limit) is exactly what this is NOT", () => {
    // With limit(20) the start moved on every turn past 20. Here ten
    // consecutive conversation lengths share one start.
    const starts = new Set<number>();
    for (let n = 30; n < 40; n++) starts.add(windowStart(n, P));
    expect(starts.size).toBe(1);
    expect([...starts][0]).toBe(10);
  });

  it("the shipped policies are sane", () => {
    expect(TEXT_WINDOW.min).toBeGreaterThan(VOICE_WINDOW.min);
    expect(TEXT_WINDOW.step).toBeGreaterThan(0);
    expect(VOICE_WINDOW.step).toBeGreaterThan(0);
    expect(TEXT_WINDOW.perMessage).toBeGreaterThan(VOICE_WINDOW.perMessage);
  });
});

describe("trimHistory", () => {
  const long = "x".repeat(100);
  it("never trims the newest message", () => {
    const out = trimHistory(
      [
        { role: "user", content: long },
        { role: "assistant", content: long },
      ],
      10
    );
    expect(out[0].content.length).toBeLessThan(100);
    expect(out[0].content.endsWith("[… trimmed for length]")).toBe(true);
    expect(out[1].content).toBe(long);
  });
  it("leaves short messages untouched and is deterministic", () => {
    const turns = [
      { role: "user" as const, content: "hi" },
      { role: "assistant" as const, content: "hello" },
      { role: "user" as const, content: "ok" },
    ];
    expect(trimHistory(turns, 10)).toEqual(turns);
    expect(trimHistory([{ role: "user", content: long }, ...turns], 10)).toEqual(
      trimHistory([{ role: "user", content: long }, ...turns], 10)
    );
  });
});

describe("renderSummary", () => {
  it("renders nothing for an empty summary and labels a real one", () => {
    expect(renderSummary("")).toBe("");
    expect(renderSummary("   ")).toBe("");
    expect(renderSummary("the Owner decided X.")).toMatch(/^EARLIER IN THIS CONVERSATION/);
    expect(renderSummary("the Owner decided X.")).toContain("the Owner decided X.");
  });
});
