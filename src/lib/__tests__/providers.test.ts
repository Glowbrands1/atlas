import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { getProvider, availableProviders, providerStatus } from "../providers";

/**
 * Provider selection. This is the function that decides which brain answers,
 * and until a.50 nothing exercised it: the only way to find out what it does
 * with no keys, or with the preferred brain dark, was to take a key away in
 * production and watch. s43's outage is the case in point - Gemini's quota ran
 * out and /api/status still reported it available, because "available" means
 * "a key is set" and nothing said so out loud.
 */

const KEYS = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "XAI_API_KEY",
  "GEMINI_API_KEY",
  "DEEPSEEK_API_KEY",
  "MISTRAL_API_KEY",
  "GROQ_API_KEY",
  "CEREBRAS_API_KEY",
  "OPENROUTER_API_KEY",
  "PERPLEXITY_API_KEY",
] as const;

const saved: Record<string, string | undefined> = {};
for (const k of KEYS) saved[k] = process.env[k];

beforeEach(() => {
  for (const k of KEYS) delete process.env[k];
});

afterAll(() => {
  for (const k of KEYS)
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
});

describe("getProvider", () => {
  it("degrades to the stub when no key exists anywhere - never throws", () => {
    expect(getProvider().id).toBe("stub");
    expect(getProvider("anthropic").id).toBe("stub");
  });

  it("returns the preferred brain when it has a key", () => {
    process.env.GEMINI_API_KEY = "k";
    process.env.ANTHROPIC_API_KEY = "k";
    expect(getProvider("gemini").id).toBe("gemini");
  });

  it("falls back silently when the preferred brain is dark", () => {
    process.env.DEEPSEEK_API_KEY = "k";
    expect(getProvider("anthropic").id).toBe("deepseek");
  });

  it("ignores a preference that names no provider at all", () => {
    process.env.XAI_API_KEY = "k";
    expect(getProvider("nonesuch").id).toBe("xai");
  });

  it("prefers Anthropic by registry order when several keys are set", () => {
    process.env.MISTRAL_API_KEY = "k";
    process.env.ANTHROPIC_API_KEY = "k";
    process.env.GEMINI_API_KEY = "k";
    expect(getProvider().id).toBe("anthropic");
  });

  /**
   * The constraint any failover has to be honest about: only Anthropic
   * implements chatWithTools. A turn that falls over to another brain loses
   * every tool ATLAS has, so it must say so rather than answer as if it still
   * had hands. If this test ever fails because a second provider grew tools,
   * that is good news - and the failover copy needs updating with it.
   */
  it("exposes tools on Anthropic and on nothing else", () => {
    for (const k of KEYS) process.env[k] = "k";
    const withTools = availableProviders()
      .filter((p) => typeof p.chatWithTools === "function")
      .map((p) => p.id);
    expect(withTools).toEqual(["anthropic"]);
  });
});

describe("availableProviders", () => {
  it("is empty when nothing is configured, and never includes the stub", () => {
    expect(availableProviders()).toEqual([]);
    for (const k of KEYS) process.env[k] = "k";
    expect(availableProviders().map((p) => p.id)).not.toContain("stub");
  });

  it("lists every configured brain in registry order", () => {
    process.env.ANTHROPIC_API_KEY = "k";
    process.env.GEMINI_API_KEY = "k";
    process.env.MISTRAL_API_KEY = "k";
    expect(availableProviders().map((p) => p.id)).toEqual([
      "anthropic",
      "gemini",
      "mistral",
    ]);
  });
});

describe("providerStatus", () => {
  it("reports every registered brain plus the stub, with the stub always up", () => {
    const s = providerStatus();
    expect(s.map((x) => x.id)).toEqual([...KEYS.map(keyToId), "stub"]);
    expect(s.find((x) => x.id === "stub")?.available).toBe(true);
  });

  /**
   * s43's headline, written down as an assertion: this field reads config,
   * not health. Gemini reported `available` through an entire quota outage.
   * The name is a promise the function does not keep, and anything reading it
   * has to know that.
   */
  it("reports availability from key PRESENCE, not from a live call", () => {
    expect(providerStatus().every((p) => p.available === (p.id === "stub"))).toBe(true);
    process.env.GEMINI_API_KEY = "a-revoked-key";
    expect(providerStatus().find((p) => p.id === "gemini")?.available).toBe(true);
  });
});

function keyToId(k: string): string {
  return k.replace("_API_KEY", "").toLowerCase();
}

describe("a.85 model tiering", () => {
  it("fast tier routes to the fast model, default to the answering model", async () => {
    const { modelFor, ANTHROPIC_MODEL, ANTHROPIC_FAST_MODEL } = await import("../providers");
    expect(modelFor()).toBe(ANTHROPIC_MODEL);
    expect(modelFor({})).toBe(ANTHROPIC_MODEL);
    expect(modelFor({ tier: "fast" })).toBe(ANTHROPIC_FAST_MODEL);
    expect(ANTHROPIC_FAST_MODEL).not.toBe(ANTHROPIC_MODEL);
  });
});

describe("a.86 tool result caps and timeouts", () => {
  it("clips a big result and says so, but never a source file", async () => {
    const { clipToolResult, TOOL_RESULT_CAP, TOOL_RESULT_CAP_FULL, toolResultCap } = await import("../providers");
    const big = "x".repeat(TOOL_RESULT_CAP + 5000);
    const out = clipToolResult("check_inbox", big);
    expect(out.length).toBeLessThan(big.length);
    expect(out).toContain("trimmed from " + big.length);
    expect(clipToolResult("read_own_file", big)).toBe(big);
    expect(toolResultCap("read_own_file")).toBe(TOOL_RESULT_CAP_FULL);
    expect(clipToolResult("check_inbox", "small")).toBe("small");
  });
  it("the timeouts are finite and ordered", async () => {
    const { PROVIDER_TIMEOUT_MS, ANTHROPIC_TIMEOUT_MS } = await import("../providers");
    expect(PROVIDER_TIMEOUT_MS).toBeGreaterThan(10_000);
    expect(ANTHROPIC_TIMEOUT_MS).toBeGreaterThan(PROVIDER_TIMEOUT_MS);
    expect(ANTHROPIC_TIMEOUT_MS).toBeLessThan(300_000);
  });
});
