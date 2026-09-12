import { describe, it, expect, vi } from "vitest";
import {
  AllProvidersFailed,
  backoffMs,
  degradedNote,
  errorMessage,
  errorStatus,
  failoverChain,
  isQuotaRefusal,
  isTransient,
  outageNotice,
  runWithFailover,
  label,
  withBudget,
  BudgetExceeded,
  type FailureNote,
} from "../resilience";

/**
 * The live defect these tests pin, from atlas-brain-triage-s39 and confirmed in
 * source in s43: one bare provider call, no retry, no failover, and a user
 * message already committed to the database before the call is made. The
 * three things that must hold are (1) a busy brain is retried, (2) a dead one
 * is stepped over, and (3) nothing ever leaves a turn without a reply.
 */

const noSleep = () => Promise.resolve();
const apiErr = (id: string, status: number, body = "") =>
  new Error(`${id} API ${status}: ${body}`);
const sdkErr = (status: number, message = "overloaded") =>
  Object.assign(new Error(message), { status });

describe("errorMessage / errorStatus", () => {
  it("reads the status the Anthropic SDK puts on the error object", () => {
    expect(errorStatus(sdkErr(529))).toBe(529);
  });

  it("reads the status out of the adapters' own message format", () => {
    expect(errorStatus(apiErr("gemini", 429, "quota"))).toBe(429);
    expect(errorStatus(apiErr("mistral", 503))).toBe(503);
  });

  it("does NOT mistake a number in a response body for a status", () => {
    expect(errorStatus(new Error("returned 8192 tokens, expected 512"))).toBeNull();
    expect(errorStatus(new Error("connection reset"))).toBeNull();
  });

  it("survives a thrown non-Error", () => {
    expect(errorMessage("plain string")).toBe("plain string");
    expect(errorMessage({ a: 1 })).toBe('{"a":1}');
    expect(errorStatus("nothing here")).toBeNull();
    expect(errorStatus(null)).toBeNull();
  });

  it("ignores a nonsense status on the object", () => {
    expect(errorStatus({ status: 99 })).toBeNull();
    expect(errorStatus({ status: "429" })).toBeNull();
  });
});

describe("isTransient", () => {
  it("retries overload and gateway failures", () => {
    for (const s of [408, 425, 500, 502, 503, 504, 529])
      expect(isTransient(sdkErr(s)), String(s)).toBe(true);
  });

  it("does not retry a fact about the request or the key", () => {
    for (const s of [400, 401, 403, 404, 422])
      expect(isTransient(sdkErr(s)), String(s)).toBe(false);
  });

  /**
   * s42's lesson: a 429 that is rate limiting clears in a second; a 429 that
   * is a billing refusal is definitive on the first read, and retrying it
   * just burns the turn before failing over to a brain that would have
   * answered. This is the s43 Gemini outage, exactly.
   */
  it("treats a rate-limit 429 as weather and a quota 429 as a fact", () => {
    expect(isTransient(apiErr("anthropic", 429, "rate limit exceeded"))).toBe(true);
    expect(
      isTransient(
        apiErr("gemini", 429, "You exceeded your current quota, please check your plan and billing")
      )
    ).toBe(false);
    expect(isQuotaRefusal("insufficient credit balance")).toBe(true);
    expect(isQuotaRefusal("too many requests")).toBe(false);
  });

  it("retries a dropped socket, which carries no status at all", () => {
    expect(isTransient(new Error("fetch failed"))).toBe(true);
    expect(isTransient(new Error("socket hang up"))).toBe(true);
    expect(isTransient(new Error("ECONNRESET"))).toBe(true);
    expect(isTransient(new Error("Overloaded"))).toBe(true);
  });

  it("does not retry something it cannot classify", () => {
    expect(isTransient(new Error("gemini returned no content (MAX_TOKENS)"))).toBe(false);
  });
});

describe("backoffMs", () => {
  it("doubles from 400ms and caps at 4s", () => {
    expect([1, 2, 3, 4, 5, 6].map((n) => backoffMs(n))).toEqual([
      400, 800, 1600, 3200, 4000, 4000,
    ]);
  });
  it("is zero before the first retry", () => {
    expect(backoffMs(0)).toBe(0);
    expect(backoffMs(-1)).toBe(0);
  });
});

describe("failoverChain", () => {
  const P = ["anthropic", "openai", "gemini"].map((id) => ({ id }));

  it("puts the preferred brain first and keeps registry order behind it", () => {
    expect(failoverChain(P, "gemini").map((p) => p.id)).toEqual([
      "gemini",
      "anthropic",
      "openai",
    ]);
  });

  it("falls back to registry order when the preference names nothing", () => {
    expect(failoverChain(P, "nonesuch").map((p) => p.id)).toEqual([
      "anthropic",
      "openai",
      "gemini",
    ]);
    expect(failoverChain(P).map((p) => p.id)).toEqual([
      "anthropic",
      "openai",
      "gemini",
    ]);
  });

  it("never repeats a brain and never invents one", () => {
    expect(failoverChain([], "anthropic")).toEqual([]);
    const dup = [{ id: "a" }, { id: "a" }, { id: "b" }];
    expect(failoverChain(dup, "a").map((p) => p.id)).toEqual(["a", "b"]);
  });
});

describe("runWithFailover", () => {
  it("returns the first brain's answer and reports it undegraded", async () => {
    const r = await runWithFailover(
      [{ id: "anthropic", run: async () => "hello" }],
      { sleep: noSleep }
    );
    expect(r).toMatchObject({ value: "hello", providerUsed: "anthropic", degraded: false });
    expect(r.failures).toEqual([]);
  });

  it("retries the SAME brain on a transient failure before moving on", async () => {
    let calls = 0;
    const r = await runWithFailover(
      [
        {
          id: "anthropic",
          run: async () => {
            calls++;
            if (calls === 1) throw sdkErr(529);
            return "second time lucky";
          },
        },
        { id: "gemini", run: async () => "should not be reached" },
      ],
      { sleep: noSleep }
    );
    expect(calls).toBe(2);
    expect(r.providerUsed).toBe("anthropic");
    expect(r.degraded).toBe(false);
    expect(r.failures).toHaveLength(1);
  });

  it("does NOT retry a definitive failure - it steps straight over it", async () => {
    let anthropic = 0;
    const r = await runWithFailover(
      [
        { id: "anthropic", run: async () => { anthropic++; throw sdkErr(401, "bad key"); } },
        { id: "gemini", run: async () => "gemini answered" },
      ],
      { sleep: noSleep }
    );
    expect(anthropic).toBe(1);
    expect(r).toMatchObject({ value: "gemini answered", providerUsed: "gemini", degraded: true });
  });

  it("walks the whole chain and reports which brain finally answered", async () => {
    const seen: string[] = [];
    const r = await runWithFailover(
      [
        { id: "anthropic", run: async () => { seen.push("a"); throw sdkErr(500); } },
        { id: "openai", run: async () => { seen.push("o"); throw sdkErr(503); } },
        { id: "deepseek", run: async () => { seen.push("d"); return "ok"; } },
      ],
      { sleep: noSleep, retries: 0 }
    );
    expect(seen).toEqual(["a", "o", "d"]);
    expect(r.providerUsed).toBe("deepseek");
    expect(r.degraded).toBe(true);
    expect(r.failures.map((f) => f.provider)).toEqual(["anthropic", "openai"]);
  });

  it("announces each handover so the turn can say what happened", async () => {
    const onFailover = vi.fn();
    await runWithFailover(
      [
        { id: "anthropic", run: async () => { throw sdkErr(500); } },
        { id: "gemini", run: async () => "ok" },
      ],
      { sleep: noSleep, retries: 0, onFailover }
    );
    expect(onFailover).toHaveBeenCalledTimes(1);
    expect(onFailover.mock.calls[0][0]).toBe("anthropic");
    expect(onFailover.mock.calls[0][1]).toBe("gemini");
  });

  it("throws AllProvidersFailed carrying every reason, never a bare error", async () => {
    await expect(
      runWithFailover(
        [
          { id: "anthropic", run: async () => { throw sdkErr(500); } },
          { id: "gemini", run: async () => { throw apiErr("gemini", 429, "quota exceeded"); } },
        ],
        { sleep: noSleep, retries: 0 }
      )
    ).rejects.toBeInstanceOf(AllProvidersFailed);

    try {
      await runWithFailover(
        [{ id: "mistral", run: async () => { throw sdkErr(403, "forbidden"); } }],
        { sleep: noSleep, retries: 0 }
      );
      throw new Error("should have thrown");
    } catch (err) {
      const f = (err as AllProvidersFailed).failures;
      expect(f).toHaveLength(1);
      expect(f[0]).toMatchObject({ provider: "mistral", status: 403, transient: false });
    }
  });

  it("throws rather than hanging when there is nothing to call at all", async () => {
    await expect(runWithFailover([], { sleep: noSleep })).rejects.toBeInstanceOf(
      AllProvidersFailed
    );
  });

  /**
   * "A budget is a claim about the slowest thing it wraps" (s42). The deadline
   * gates the START of an attempt and never aborts one in flight - a budget
   * that can kill the call it is protecting loses the answer it was there to
   * save.
   */
  it("stops STARTING attempts past the deadline, and never aborts one in flight", async () => {
    let clock = 0;
    const now = () => clock;
    let started = 0;
    await expect(
      runWithFailover(
        [
          { id: "anthropic", run: async () => { started++; clock = 5000; throw sdkErr(500); } },
          { id: "gemini", run: async () => { started++; return "too late"; } },
        ],
        { sleep: noSleep, retries: 0, deadline: 1000, now }
      )
    ).rejects.toBeInstanceOf(AllProvidersFailed);
    expect(started).toBe(1);
  });

  it("lets a slow first attempt finish even when it blows the deadline", async () => {
    let clock = 0;
    const r = await runWithFailover(
      [{ id: "anthropic", run: async () => { clock = 999_999; return "worth waiting for"; } }],
      { sleep: noSleep, deadline: 1, now: () => clock }
    );
    expect(r.value).toBe("worth waiting for");
  });

  it("backs off between retries instead of hammering", async () => {
    const waits: number[] = [];
    await expect(
      runWithFailover(
        [{ id: "anthropic", run: async () => { throw sdkErr(529); } }],
        { sleep: async (ms) => { waits.push(ms); }, retries: 2 }
      )
    ).rejects.toBeInstanceOf(AllProvidersFailed);
    expect(waits).toEqual([400, 800]);
  });
});

describe("what ATLAS actually says", () => {
  it("names both brains and admits the tools are gone", () => {
    const s = degradedNote("anthropic", "deepseek", true);
    expect(s).toContain("Claude");
    expect(s).toContain("DeepSeek");
    expect(s).toMatch(/no tools/i);
    expect(s).toMatch(/no hands on your PC/i);
  });

  it("does not claim lost tools when nothing was lost", () => {
    const s = degradedNote("anthropic", "openai", false);
    expect(s).not.toMatch(/no tools/i);
    expect(s).toContain("OpenAI");
  });

  /**
   * The whole point of the file: this string is what gets written into the
   * conversation when nothing answered, so the user's message is never left
   * sitting there alone.
   */
  it("gives a reply even when every brain refused", () => {
    const failures: FailureNote[] = [
      { provider: "anthropic", message: "Overloaded", status: 529, transient: true },
      { provider: "gemini", message: "You exceeded your current quota", status: 429, transient: false },
    ];
    const s = outageNotice(failures);
    expect(s.length).toBeGreaterThan(80);
    expect(s).toContain("Claude");
    expect(s).toContain("Gemini");
    expect(s).toMatch(/quota/i);
    expect(s).toMatch(/saved/i);
  });

  it("still says something useful with no failures recorded", () => {
    expect(outageNotice([]).length).toBeGreaterThan(40);
  });

  it("does not promise a retry will work when the failure was definitive", () => {
    const s = outageNotice([
      { provider: "mistral", message: "forbidden", status: 403, transient: false },
    ]);
    expect(s).not.toMatch(/may well work/i);
  });

  it("uses names the Owner would recognise, and passes unknown ids through", () => {
    expect(label("anthropic")).toBe("Claude");
    expect(label("xai")).toBe("Grok");
    expect(label("something-new")).toBe("something-new");
  });
});

/**
 * a.63, item E11. withBudget was private to council.ts and the checkup gate
 * was about to grow a second copy. The gate's own failure is what forced it
 * out: six provider calls awaited in sequence with no clock on any of them,
 * so one hung socket spent the whole function budget and the step returned
 * nothing at all.
 */
describe("withBudget", () => {
  it("passes a value straight through when the work beats the clock", async () => {
    await expect(withBudget(Promise.resolve("done"), 1000, "fast")).resolves.toBe("done");
  });

  it("rejects with the label and the budget when it does not", async () => {
    const never = new Promise<string>(() => {});
    await expect(withBudget(never, 10, "gemini")).rejects.toThrow(/gemini exceeded 10ms/);
  });

  /**
   * The typed error is the point: the checkup gate reports "this brain is
   * slow" and "this brain is broken" as different findings, and matching on
   * a message string to tell them apart is how that breaks silently later.
   */
  it("throws a BudgetExceeded carrying its label and budget", async () => {
    const never = new Promise<string>(() => {});
    await withBudget(never, 5, "xai").catch((err) => {
      expect(err).toBeInstanceOf(BudgetExceeded);
      expect(err.label).toBe("xai");
      expect(err.ms).toBe(5);
      expect(err.name).toBe("BudgetExceeded");
    });
    expect.assertions(4);
  });

  it("lets a real rejection through as itself, not as a timeout", async () => {
    const boom = Promise.reject(new Error("429 quota"));
    await expect(withBudget(boom, 1000, "mistral")).rejects.toThrow("429 quota");
    await withBudget(Promise.reject(new Error("429 quota")), 1000, "mistral").catch((e) => {
      expect(e).not.toBeInstanceOf(BudgetExceeded);
    });
  });

  /**
   * The bug in the copy this replaced: a pending setTimeout left behind on
   * every call that finished first. On a serverless function that is a timer
   * holding the instance awake after the work is done.
   */
  it("clears its timer whichever side wins", async () => {
    const clear = vi.spyOn(globalThis, "clearTimeout");
    try {
      clear.mockClear();
      await withBudget(Promise.resolve(1), 60_000, "quick");
      expect(clear, "work won").toHaveBeenCalled();

      clear.mockClear();
      await withBudget(new Promise<void>(() => {}), 5, "slow").catch(() => {});
      expect(clear, "budget won").toHaveBeenCalled();
    } finally {
      clear.mockRestore();
    }
  });

  it("does not disturb an already-settled promise", async () => {
    const p = Promise.resolve("value");
    await expect(withBudget(p, 1, "settled")).resolves.toBe("value");
  });
});
