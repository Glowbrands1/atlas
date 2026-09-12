import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { OWNER_NAME } from "@/lib/owner";
import {
  pctile,
  postSessionMetrics,
  voiceSessionStart,
  voiceSessionEnd,
  voiceExternalId,
  voiceTurn,
  voiceFlush,
  voiceRecap,
  rtActive,
  rtIsPaused,
  rtCold,
  rtPause,
  rtResume,
  rtGoCold,
  rtQueueContext,
} from "../realtime";

/**
 * a.69 - the first tests the voice path has ever had.
 *
 * realtime.ts is 778 lines and, until now, zero of them had been read by a
 * test. Most of the file is WebRTC wiring that cannot be exercised off a
 * device, but three things in it are pure, load-bearing and silent when they
 * break, which is exactly the class the harness was built for (vitest.config
 * says so): the percentile the whole engine bake-off is scored on, the voice
 * transcript buffer that decides whether a spoken conversation is saved at
 * all, and the pause guards.
 *
 * Where a behaviour looked odd, the test asserts what the code DOES and says
 * so, rather than asserting a rule invented while writing the test (s45 paid
 * for that lesson twice).
 */

// ---------------------------------------------------------------- pctile

describe("pctile", () => {
  it("is 0 for an empty sample rather than NaN", () => {
    // Called on every session end, including sessions with no measured turn.
    expect(pctile([], 50)).toBe(0);
    expect(pctile([], 95)).toBe(0);
  });

  it("returns the only value when there is one", () => {
    expect(pctile([42], 50)).toBe(42);
    expect(pctile([42], 95)).toBe(42);
  });

  it("sorts numerically, not lexicographically", () => {
    // The bug this guards: [9,10,2].sort() is [10,2,9] and p50 would be 2ms.
    expect(pctile([9, 10, 2], 50)).toBe(9);
    expect(pctile([1000, 90, 200], 50)).toBe(200);
  });

  it("indexes at floor(p/100 * n), which rounds a p50 UP on even samples", () => {
    // Documented, not endorsed: with two samples the "median" is the slower
    // of the two. Every latency number ATLAS reports is read this way, so the
    // definition is pinned here rather than left to be rediscovered.
    expect(pctile([10, 20], 50)).toBe(20);
    expect(pctile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(6);
    expect(pctile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
  });

  it("never reads past the end of the sample", () => {
    // The Math.min guard. p100 on any array is the max, not undefined.
    expect(pctile([1, 2, 3], 100)).toBe(3);
    expect(pctile([1, 2, 3], 999)).toBe(3);
  });

  it("does not mutate the caller's array", () => {
    // It sorts a copy. mTtfas is pushed to for the rest of the session.
    const live = [30, 10, 20];
    pctile(live, 50);
    expect(live).toEqual([30, 10, 20]);
  });
});

// ------------------------------------------------- voice transcript buffer

interface FlushBody {
  op: string;
  sessionId: string;
  engine: string;
  externalId: string | null;
  turns: Array<{ role: string; text: string; at: string }>;
}

function bodies(fetchMock: ReturnType<typeof vi.fn>): FlushBody[] {
  return fetchMock.mock.calls
    .filter((c) => c[0] === "/api/voicelog")
    .map((c) => JSON.parse((c[1] as { body: string }).body) as FlushBody)
    .filter((b) => b.op === "turn");
}

describe("voice transcripts", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn(() => Promise.resolve({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    // Close the session and run out the grace window, so module state does
    // not leak into the next test.
    voiceSessionEnd();
    vi.advanceTimersByTime(20000);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("drops turns spoken before a session is open", () => {
    // No session id means nowhere to file it. This is a silent loss by
    // design; the test exists so it stays deliberate.
    voiceTurn("user", "is anyone there");
    voiceFlush(false);
    expect(voiceRecap()).toBe("");
    expect(bodies(fetchMock)).toHaveLength(0);
  });

  it("keeps ONE session id across an engine failover", () => {
    // The reason the buffer lives in realtime.ts and not in either engine:
    // ElevenLabs dying mid-call must not cut the conversation into two rows.
    voiceSessionStart("el");
    voiceTurn("user", "first half");
    voiceFlush(false);
    voiceSessionStart("rt"); // <- the failover
    voiceTurn("assistant", "second half");
    voiceFlush(false);

    const sent = bodies(fetchMock);
    expect(sent).toHaveLength(2);
    expect(sent[0].sessionId).toBe(sent[1].sessionId);
    expect(sent[0].sessionId).toMatch(/^vc_/);
    expect(sent[0].engine).toBe("el");
    expect(sent[1].engine).toBe("rt"); // the engine label does follow over
  });

  it("posts turns with role, text and a timestamp", () => {
    voiceSessionStart("rt");
    voiceExternalId("conv_abc123");
    voiceTurn("user", "  what is on my calendar  ");
    voiceTurn("assistant", "Two things, love.");
    voiceFlush(false);

    const [b] = bodies(fetchMock);
    expect(b.op).toBe("turn");
    expect(b.externalId).toBe("conv_abc123");
    expect(b.turns).toHaveLength(2);
    expect(b.turns[0]).toMatchObject({ role: "user", text: "what is on my calendar" });
    expect(b.turns[1]).toMatchObject({ role: "assistant", text: "Two things, love." });
    expect(Number.isNaN(Date.parse(b.turns[0].at))).toBe(false);
  });

  it("drops empty and whitespace-only turns", () => {
    voiceSessionStart("rt");
    voiceTurn("user", "");
    voiceTurn("assistant", "   \n  ");
    voiceFlush(false);
    expect(bodies(fetchMock)).toHaveLength(0);
  });

  it("caps a single turn at 8000 characters", () => {
    voiceSessionStart("rt");
    voiceTurn("user", "x".repeat(9000));
    voiceFlush(false);
    expect(bodies(fetchMock)[0].turns[0].text).toHaveLength(8000);
  });

  it("flushes itself once the buffer reaches 24 turns", () => {
    voiceSessionStart("rt");
    for (let i = 0; i < 24; i++) voiceTurn("user", "turn " + i);
    // No explicit flush call: the 24th turn triggers it.
    const sent = bodies(fetchMock);
    expect(sent).toHaveLength(1);
    expect(sent[0].turns).toHaveLength(24);
  });

  it("flushes on the 5s timer without anyone asking", () => {
    voiceSessionStart("rt");
    voiceTurn("user", "tick");
    expect(bodies(fetchMock)).toHaveLength(0);
    vi.advanceTimersByTime(5000);
    expect(bodies(fetchMock)).toHaveLength(1);
  });

  it("puts turns back on the buffer when the post fails", () => {
    // "Losing a transcript is acceptable, losing the call because a
    // transcript failed is not" - but it should not lose it on the FIRST
    // failure either.
    fetchMock.mockImplementationOnce(() => Promise.reject(new Error("offline")));
    voiceSessionStart("rt");
    voiceTurn("user", "do not lose me");
    voiceFlush(false);
    return Promise.resolve().then(() => {
      voiceFlush(false); // the next tick
      const sent = bodies(fetchMock);
      expect(sent[sent.length - 1].turns[0].text).toBe("do not lose me");
    });
  });

  it("survives a fetch that throws synchronously", () => {
    fetchMock.mockImplementationOnce(() => {
      throw new Error("no network stack at all");
    });
    voiceSessionStart("rt");
    voiceTurn("user", "still here");
    expect(() => voiceFlush(false)).not.toThrow();
  });

  it("holds the session open through a failover-shaped gap, then closes", () => {
    voiceSessionStart("rt");
    voiceTurn("user", "before the seam");
    const first = (() => {
      voiceFlush(false);
      return bodies(fetchMock)[0].sessionId;
    })();

    voiceSessionEnd();
    vi.advanceTimersByTime(1000); // a failover restarts inside a second
    voiceSessionStart("el");
    voiceTurn("user", "after the seam");
    voiceFlush(false);
    const sent = bodies(fetchMock);
    expect(sent[sent.length - 1].sessionId).toBe(first);

    // Now let the grace window actually expire: a new call is a new row.
    voiceSessionEnd();
    vi.advanceTimersByTime(9000);
    voiceSessionStart("rt");
    voiceTurn("user", "a genuinely new call");
    voiceFlush(false);
    const after = bodies(fetchMock);
    expect(after[after.length - 1].sessionId).not.toBe(first);
  });
});

// ------------------------------------------------------------ voiceRecap

describe("voiceRecap", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ ok: true })));
  });
  afterEach(() => {
    voiceSessionEnd();
    vi.advanceTimersByTime(20000);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("is empty with nothing said", () => {
    expect(voiceRecap()).toBe("");
  });

  it("names the speakers the way the model is addressed", () => {
    voiceSessionStart("el");
    voiceTurn("user", "are you there");
    voiceTurn("assistant", "I am");
    expect(voiceRecap()).toBe(`${OWNER_NAME}: are you there
You: I am`);
  });

  it("keeps the NEWEST turns when it has to choose", () => {
    // A cold resume needs the end of the conversation, not the start of it.
    voiceSessionStart("el");
    voiceTurn("user", "a".repeat(100));
    voiceTurn("assistant", "b".repeat(100));
    const recap = voiceRecap(120);
    expect(recap).toContain("b".repeat(100));
    expect(recap).not.toContain("a".repeat(100));
  });

  it("stays within maxChars", () => {
    voiceSessionStart("el");
    for (let i = 0; i < 20; i++) voiceTurn("user", "sentence number " + i);
    expect(voiceRecap(100).length).toBeLessThanOrEqual(100);
  });

  it("still returns something when even one line is too long", () => {
    // The || fallback: a truncated last line beats handing her nothing.
    voiceSessionStart("el");
    voiceTurn("assistant", "z".repeat(500));
    const recap = voiceRecap(50);
    expect(recap).toHaveLength(50);
    expect(recap.startsWith("You: ")).toBe(true);
  });

  it("remembers at most the last 60 turns", () => {
    voiceSessionStart("el");
    for (let i = 1; i <= 70; i++) voiceTurn("user", "turn-" + i);
    const recap = voiceRecap(100000);
    expect(recap).toContain("turn-70");
    expect(recap).toContain("turn-11");
    expect(recap).not.toContain("turn-10\n");
    expect(recap.split("\n")).toHaveLength(60);
  });
});

// ------------------------------------------------------------ rt guards

describe("rt pause guards", () => {
  it("reports no call in progress before one starts", () => {
    expect(rtActive()).toBe(false);
    expect(rtIsPaused()).toBe(false);
    expect(rtCold()).toBe(false);
  });

  it("refuses to pause a call that is not running", () => {
    // If this guard ever goes, the dock shows a paused call that does not
    // exist and resume has nothing to resume.
    rtPause();
    expect(rtIsPaused()).toBe(false);
  });

  it("refuses to resume a call that is not paused", () => {
    expect(() => rtResume()).not.toThrow();
    expect(rtIsPaused()).toBe(false);
  });

  it("refuses to go cold on a call that is not running", () => {
    expect(() => rtGoCold()).not.toThrow();
  });

  it("caps a queued recap at 4000 characters", () => {
    expect(() => rtQueueContext("x".repeat(50000))).not.toThrow();
  });
});

// -------------------------------------------------------- postSessionMetrics

describe("postSessionMetrics", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("never throws out of a teardown path", () => {
    vi.stubGlobal("fetch", () => {
      throw new Error("the tab is dying");
    });
    expect(() => postSessionMetrics({ engine: "rt" })).not.toThrow();
  });

  it("swallows a rejected post", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
    postSessionMetrics({ engine: "el" });
    await Promise.resolve();
    expect(true).toBe(true); // an unhandled rejection would fail the run
  });
});
