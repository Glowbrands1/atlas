import { describe, it, expect } from "vitest";
import {
  SEATS,
  COUNCIL_SEAT_IDS,
  isCouncilSeat,
  rosterAllows,
  seatSpec,
} from "../seats";
import { TOKEN_PRICES } from "../pricing";
import { MONEY_ROWS } from "../subscriptions";
import { ENV_SPEC } from "../env";
import { providerStatus } from "../providers";
import { seatName } from "../council-view";

/**
 * a.114 - the roster is the one list every seat-aware surface reads. These
 * tests are the anti-rot guarantee for that: add a brain to seats.ts and
 * forget its price, its money row, its env entry or its transcript name, and
 * this fails instead of the Settings page quietly showing a short list.
 */

describe("the roster", () => {
  it("has unique ids, key vars and model vars", () => {
    const ids = SEATS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    const keys = SEATS.map((s) => s.keyEnv);
    expect(new Set(keys).size).toBe(keys.length);
    const models = SEATS.map((s) => s.modelEnv);
    expect(new Set(models).size).toBe(models.length);
  });

  it("seats everyone but the chair", () => {
    expect(COUNCIL_SEAT_IDS).not.toContain("anthropic");
    expect(COUNCIL_SEAT_IDS.length).toBe(SEATS.length - 1);
    expect(isCouncilSeat("groq")).toBe(true);
    expect(isCouncilSeat("perplexity")).toBe(true);
    expect(isCouncilSeat("anthropic")).toBe(false);
    expect(isCouncilSeat("stub")).toBe(false);
    expect(isCouncilSeat("nonesuch")).toBe(false);
  });

  it("is exactly what the provider registry knows, in the same order", () => {
    expect(providerStatus().map((p) => p.id)).toEqual([...SEATS.map((s) => s.id), "stub"]);
  });

  it("gives every seat a price row, a money row and a transcript name", () => {
    for (const s of SEATS) {
      expect(TOKEN_PRICES[s.id], s.id + " needs a TOKEN_PRICES entry").toBeDefined();
      expect(TOKEN_PRICES[s.id].model, s.id + " price row names the default model").toBe(s.defaultModel);
      expect(
        MONEY_ROWS.some((r) => r.priceKey === s.id),
        s.id + " needs a MONEY_ROWS row"
      ).toBe(true);
      expect(seatName(s.id), s.id + " needs a transcript name").toBe(s.seatName);
      expect(seatName(s.id)).not.toBe(s.id);
    }
  });

  it("documents every seat's key and model variables, with the default as the fallback", () => {
    for (const s of SEATS) {
      const k = ENV_SPEC.find((e) => e.name === s.keyEnv);
      expect(k, s.keyEnv + " missing from ENV_SPEC").toBeDefined();
      const m = ENV_SPEC.find((e) => e.name === s.modelEnv);
      expect(m, s.modelEnv + " missing from ENV_SPEC").toBeDefined();
      expect(m!.fallback, s.modelEnv + " fallback must equal the roster default").toBe(s.defaultModel);
    }
  });

  it("gives the OpenAI-compatible seats a base url, and the two custom adapters none", () => {
    for (const s of SEATS) {
      if (s.id === "anthropic" || s.id === "gemini") expect(s.baseUrl).toBeUndefined();
      else {
        expect(s.baseUrl, s.id).toMatch(/^https:\/\//);
        expect(s.baseUrlEnv, s.id).toMatch(/_BASE_URL$/);
      }
    }
  });

  it("points Perplexity at its bare host - its endpoint has no /v1", () => {
    expect(seatSpec("perplexity")!.baseUrl).toBe("https://api.perplexity.ai");
  });

  it("no seat still defaults to a model its vendor retired", () => {
    // Read off the vendors' own pages on 2026-09-04: xAI no longer serves
    // grok-4; OpenAI no longer lists gpt-5.2 as current.
    expect(seatSpec("xai")!.defaultModel).not.toBe("grok-4");
    expect(seatSpec("openai")!.defaultModel).not.toBe("gpt-5.2");
  });

  it("every seat says where a key comes from and what it costs, in words", () => {
    for (const s of SEATS) {
      expect(s.getKey).toMatch(/^https:\/\//);
      expect(s.console).toMatch(/^https:\/\//);
      expect(s.costNote.length).toBeGreaterThan(20);
      expect(s.brings.length).toBeGreaterThan(10);
    }
  });

  it("offers at least three seats that cost nothing to turn on", () => {
    const free = SEATS.filter((s) => s.council && (s.cost === "free tier" || s.cost === "free credits"));
    expect(free.length).toBeGreaterThanOrEqual(3);
  });
});

describe("rosterAllows (COUNCIL_SEATS)", () => {
  it("lets everyone sit when the variable is unset or empty", () => {
    expect(rosterAllows("groq", undefined)).toBe(true);
    expect(rosterAllows("groq", "")).toBe(true);
    expect(rosterAllows("groq", " , ,")).toBe(true);
  });
  it("narrows to the named seats", () => {
    expect(rosterAllows("groq", "groq,gemini")).toBe(true);
    expect(rosterAllows("gemini", "groq,gemini")).toBe(true);
    expect(rosterAllows("openai", "groq,gemini")).toBe(false);
  });
  it("forgives case and spaces", () => {
    expect(rosterAllows("Groq", " GROQ , gemini ")).toBe(true);
    expect(rosterAllows("gemini", "groq ,GEMINI")).toBe(true);
  });
  it("ignores names that are not seats rather than failing", () => {
    expect(rosterAllows("groq", "nonesuch,groq")).toBe(true);
    expect(rosterAllows("gemini", "nonesuch")).toBe(false);
  });
});
