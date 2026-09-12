import { describe, it, expect } from "vitest";
import { TOKEN_PRICES, priceLine, perTurn, CHECKED_ON } from "../pricing";

/**
 * Pricing maths. Nothing here calls a vendor - the point is that the two
 * formatters never lie: a missing price must read as missing, and a per-turn
 * figure must be arithmetic on the table rather than a number someone typed.
 */

describe("priceLine", () => {
  it("formats a normal price to two decimals", () => {
    expect(priceLine(TOKEN_PRICES.anthropic)).toBe(
      "$5.00 in / $25.00 out per 1M tokens"
    );
  });

  it("keeps three decimals under a dollar, so $0.75 never renders as $0.75 -> $1", () => {
    expect(priceLine(TOKEN_PRICES.gemini)).toBe(
      "$0.750 in / $3.75 out per 1M tokens"
    );
  });

  it("says so plainly when the vendor does not publish the rate", () => {
    expect(priceLine(TOKEN_PRICES.groq)).toBe(
      "not published for this model version"
    );
    expect(priceLine(undefined)).toBe("not recorded");
  });

  it("never invents a number for a model it has no entry for", () => {
    expect(priceLine(TOKEN_PRICES.nope)).toBe("not recorded");
  });
});

describe("perTurn", () => {
  it("is arithmetic on the table, not a stated figure", () => {
    // 6000 in @ $5/1M + 120 out @ $25/1M = 0.030 + 0.003 = 0.033
    expect(perTurn(TOKEN_PRICES.anthropic)).toBe("about $0.033 a turn");
  });

  it("rounds sub-cent turns to words rather than a misleading $0.00", () => {
    expect(perTurn(TOKEN_PRICES.mistral)).toBe("under a cent a turn");
    expect(perTurn(TOKEN_PRICES.stub)).toBe("under a cent a turn");
  });

  it("scales with the token counts it is given", () => {
    expect(perTurn(TOKEN_PRICES.anthropic, 60_000, 1_200)).toBe(
      "about $0.330 a turn"
    );
  });

  it("returns unknown, not zero, when the price is unpublished", () => {
    expect(perTurn(TOKEN_PRICES.groq)).toBe("unknown");
    expect(perTurn(undefined)).toBe("unknown");
  });
});

describe("the price table itself", () => {
  it("carries the date it was read, in ISO form", () => {
    expect(CHECKED_ON).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("has an entry for every provider id the registry can return", () => {
    for (const id of [
      "anthropic",
      "openai",
      "xai",
      "gemini",
      "deepseek",
      "mistral",
      "stub",
    ])
      expect(TOKEN_PRICES[id], id).toBeDefined();
  });

  it("prices cached input below uncached input wherever it is offered", () => {
    for (const [id, p] of Object.entries(TOKEN_PRICES)) {
      if (p.cached == null || p.input == null) continue;
      expect(p.cached, id).toBeLessThanOrEqual(p.input);
    }
  });

  it("never prices output below input - that would be backwards for every vendor here", () => {
    for (const [id, p] of Object.entries(TOKEN_PRICES)) {
      if (p.input == null || p.output == null) continue;
      expect(p.output, id).toBeGreaterThanOrEqual(p.input);
    }
  });
});
