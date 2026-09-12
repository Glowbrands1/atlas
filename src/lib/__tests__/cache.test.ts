import { describe, it, expect } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import {
  CACHE_SEP,
  plainSystem,
  anthropicSystem,
  cachedTools,
  markCache,
  cachedMessages,
  readUsage,
  addUsage,
  type TokenUsage,
} from "../cache";

/**
 * Cache breakpoint placement. A misplaced breakpoint does not throw, does not
 * fail a gate and does not show up in any status page - it just quietly makes
 * every turn cost full price. s33 found that the only way it can be found is
 * by reading the Anthropic console after the fact. These tests are the cheap
 * way to find it before the release.
 */

const tool = (name: string) => ({
  name,
  description: name,
  input_schema: {} as Record<string, unknown>,
});

const msg = (role: "user" | "assistant", text: string) =>
  ({ role, content: text }) as Anthropic.MessageParam;

const cc = (m: Anthropic.MessageParam): boolean => {
  const c = m.content;
  if (typeof c === "string") return false;
  const last = c[c.length - 1] as { cache_control?: unknown } | undefined;
  return Boolean(last?.cache_control);
};

describe("plainSystem", () => {
  it("joins the two halves for providers with no cache API", () => {
    expect(plainSystem(`A${CACHE_SEP}B`)).toBe("A\n\nB");
  });
  it("leaves a system prompt with no separator alone", () => {
    expect(plainSystem("A")).toBe("A");
  });
  it("handles more than one separator", () => {
    expect(plainSystem(`A${CACHE_SEP}B${CACHE_SEP}C`)).toBe("A\n\nB\n\nC");
  });
});

describe("anthropicSystem", () => {
  it("returns a bare string when there is no separator - nothing is known stable", () => {
    expect(anthropicSystem("just identity")).toBe("just identity");
  });

  it("marks the STATIC half cacheable and leaves the volatile half unmarked", () => {
    const blocks = anthropicSystem(
      `identity${CACHE_SEP}volatile`
    ) as Anthropic.TextBlockParam[];
    expect(blocks).toHaveLength(2);
    expect(blocks[0].text).toBe("identity");
    expect(blocks[0].cache_control).toEqual({ type: "ephemeral" });
    expect(blocks[1].text).toBe("volatile");
    expect(blocks[1].cache_control).toBeUndefined();
  });

  it("drops an empty volatile half rather than sending an empty block (400 from the API)", () => {
    const blocks = anthropicSystem(
      `identity${CACHE_SEP}   \n `
    ) as Anthropic.TextBlockParam[];
    expect(blocks).toHaveLength(1);
    expect(blocks[0].cache_control).toEqual({ type: "ephemeral" });
  });

  it("never includes the separator itself in either half", () => {
    const blocks = anthropicSystem(
      `a${CACHE_SEP}b`
    ) as Anthropic.TextBlockParam[];
    for (const b of blocks) expect(b.text).not.toContain("CACHE-BREAK");
  });
});

describe("cachedTools", () => {
  it("marks the LAST tool only - one breakpoint caches the whole block behind it", () => {
    const out = cachedTools([tool("a"), tool("b"), tool("c")]) as unknown as {
      cache_control?: unknown;
    }[];
    expect(out.map((t) => Boolean(t.cache_control))).toEqual([
      false,
      false,
      true,
    ]);
  });
  it("marks the only tool when there is exactly one", () => {
    const out = cachedTools([tool("a")]) as unknown as {
      cache_control?: unknown;
    }[];
    expect(Boolean(out[0].cache_control)).toBe(true);
  });
  it("is a no-op on an empty tool list", () => {
    expect(cachedTools([])).toEqual([]);
  });
});

describe("markCache", () => {
  it("lifts a string body into one text block carrying the breakpoint", () => {
    const out = markCache(msg("user", "hello"));
    expect(cc(out)).toBe(true);
    expect((out.content as { text: string }[])[0].text).toBe("hello");
  });

  it("leaves an EMPTY message untouched - an empty content block is a 400", () => {
    const empty = msg("user", "   ");
    expect(markCache(empty)).toBe(empty);
    expect(markCache({ role: "user", content: [] } as Anthropic.MessageParam))
      .toEqual({ role: "user", content: [] });
  });

  it("marks only the LAST block of a multi-block message", () => {
    const m = {
      role: "user",
      content: [
        { type: "text", text: "one" },
        { type: "text", text: "two" },
      ],
    } as Anthropic.MessageParam;
    const out = markCache(m) as { content: { cache_control?: unknown }[] };
    expect(Boolean(out.content[0].cache_control)).toBe(false);
    expect(Boolean(out.content[1].cache_control)).toBe(true);
  });

  it("does not mutate its input", () => {
    const m = msg("user", "hello");
    markCache(m);
    expect(m.content).toBe("hello");
  });
});

describe("cachedMessages", () => {
  const three = () => [msg("user", "a"), msg("assistant", "b"), msg("user", "c")];

  it("marks exactly the requested index and nothing else", () => {
    const out = cachedMessages(three(), 1);
    expect(out.map(cc)).toEqual([false, true, false]);
  });

  it("is a deliberate no-op out of range - never throws inside a live voice turn", () => {
    const input = three();
    expect(cachedMessages(input, -1)).toBe(input);
    expect(cachedMessages(input, 3)).toBe(input);
    expect(cachedMessages([], 0)).toEqual([]);
  });

  it("does not mutate the array it was given", () => {
    const input = three();
    cachedMessages(input, 1);
    expect(input.map(cc)).toEqual([false, false, false]);
  });

  /**
   * The two placements the code actually uses, spelled out. chat() and step 0
   * of the tool loop break at length-2 (the turn BEFORE the newest, because
   * the newest carries this turn's unique recall rider and would never be
   * read back); every later tool step breaks at length-1.
   */
  it("chat(): length-2 breaks before the newest turn, never on it", () => {
    const turns = three();
    const out = cachedMessages(turns, turns.length - 2);
    expect(out.map(cc)).toEqual([false, true, false]);
  });

  it("chat(): a single-turn conversation gets no breakpoint at all", () => {
    const turns = [msg("user", "a")];
    expect(cachedMessages(turns, turns.length - 2)).toBe(turns);
  });

  it("tool loop step > 0: length-1 breaks on the tail", () => {
    const turns = three();
    const out = cachedMessages(turns, turns.length - 1);
    expect(out.map(cc)).toEqual([false, false, true]);
  });
});

describe("readUsage / addUsage", () => {
  const res = (u: Record<string, number>) =>
    ({ usage: u }) as unknown as Anthropic.Message;

  it("reads all four counters off the Anthropic shape", () => {
    expect(
      readUsage(
        res({
          input_tokens: 10,
          cache_read_input_tokens: 20,
          cache_creation_input_tokens: 30,
          output_tokens: 40,
        })
      )
    ).toEqual({ input: 10, cacheRead: 20, cacheWrite: 30, output: 40 });
  });

  it("reports zero rather than undefined when a provider omits a counter", () => {
    expect(readUsage(res({}))).toEqual({
      input: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
    });
    expect(readUsage({} as Anthropic.Message)).toEqual({
      input: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
    });
  });

  it("sums a multi-call tool turn - the cost of the turn is the sum of its calls", () => {
    const total: TokenUsage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    addUsage(total, res({ input_tokens: 1, output_tokens: 2 }));
    addUsage(
      total,
      res({ input_tokens: 3, cache_read_input_tokens: 5, output_tokens: 4 })
    );
    expect(total).toEqual({ input: 4, cacheRead: 5, cacheWrite: 0, output: 6 });
  });
});
