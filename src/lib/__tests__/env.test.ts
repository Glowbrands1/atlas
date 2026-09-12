import { describe, it, expect } from "vitest";
import { ENV_SPEC, inspectEnv, formatEnvReport, assertEnv } from "../env";

/**
 * a.57, item E2. The failure this guards against is not a crash - it is a
 * site that comes up looking perfectly healthy with the passcode "atlas".
 */

const quiet = () => {};

function envWith(overrides: Record<string, string | undefined> = {}) {
  const env: Record<string, string | undefined> = {};
  for (const s of ENV_SPEC) env[s.name] = "set";
  return { ...env, ...overrides };
}

describe("the spec", () => {
  it("declares each variable exactly once", () => {
    const names = ENV_SPEC.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("says what every variable is for", () => {
    for (const s of ENV_SPEC) expect(s.why.length, s.name).toBeGreaterThan(10);
  });

  it("uses only the three levels", () => {
    for (const s of ENV_SPEC)
      expect(["required", "expected", "optional"], s.name).toContain(s.level);
  });

  /**
   * A variable that is required AND has a fallback is the dangerous shape -
   * missing it produces a working site rather than a broken one. Those are
   * the ones that must never be quietly downgraded to "expected".
   */
  it("keeps the silent-fallback variables at required", () => {
    const silent = ENV_SPEC.filter((s) => s.level === "required" && s.fallback !== undefined);
    expect(silent.map((s) => s.name)).toContain("ATLAS_PASSCODE");
    expect(silent.map((s) => s.name)).toContain("DATABASE_URL");
  });
});

describe("inspectEnv", () => {
  it("is happy when everything is set", () => {
    const r = inspectEnv(envWith());
    expect(r.ok).toBe(true);
    expect(r.missingRequired).toEqual([]);
    expect(r.missingExpected).toEqual([]);
    expect(r.onFallback).toEqual([]);
    expect(r.presentCount).toBe(r.declaredCount);
  });

  it("fails on a missing required variable and names it", () => {
    const r = inspectEnv(envWith({ ATLAS_PASSCODE: undefined }));
    expect(r.ok).toBe(false);
    expect(r.missingRequired.map((s) => s.name)).toEqual(["ATLAS_PASSCODE"]);
  });

  it("treats an empty or whitespace value as unset", () => {
    expect(inspectEnv(envWith({ DATABASE_URL: "" })).ok).toBe(false);
    expect(inspectEnv(envWith({ DATABASE_URL: "   " })).ok).toBe(false);
  });

  it("does not fail the build over an expected variable", () => {
    const r = inspectEnv(envWith({ OPENAI_API_KEY: undefined }));
    expect(r.ok).toBe(true);
    expect(r.missingExpected.map((s) => s.name)).toEqual(["OPENAI_API_KEY"]);
  });

  it("does not fail the build over an optional one either", () => {
    const r = inspectEnv(envWith({ XAI_API_KEY: undefined }));
    expect(r.ok).toBe(true);
    expect(r.missingExpected).toEqual([]);
  });

  /**
   * The question E2 was written to answer: which knobs are running on a
   * value nobody chose.
   */
  it("reports which code defaults are actually in force", () => {
    const r = inspectEnv(envWith({ OPENAI_MODEL: undefined }));
    expect(r.onFallback.map((s) => s.name)).toEqual(["OPENAI_MODEL"]);
    expect(r.onFallback[0].fallback).toBe("gpt-5.6-terra");
  });

  it("counts a missing required variable as a fallback too, when it has one", () => {
    const r = inspectEnv(envWith({ ATLAS_PASSCODE: undefined }));
    expect(r.onFallback.map((s) => s.name)).toContain("ATLAS_PASSCODE");
  });

  it("survives a completely empty environment", () => {
    const r = inspectEnv({});
    expect(r.ok).toBe(false);
    expect(r.presentCount).toBe(0);
    expect(r.missingRequired.length).toBeGreaterThan(0);
  });
});

describe("the build log block", () => {
  it("spells out what a missing required variable silently becomes", () => {
    const out = formatEnvReport(inspectEnv(envWith({ ATLAS_PASSCODE: undefined })));
    expect(out).toContain("MISSING, AND THE BUILD STOPS HERE");
    expect(out).toContain("ATLAS_PASSCODE");
    expect(out).toContain("silently uses: atlas");
  });

  it("says so plainly when nothing is left to a default", () => {
    expect(formatEnvReport(inspectEnv(envWith()))).toContain("Everything declared is set explicitly");
  });

  it("names the feature that goes dark, not just the variable", () => {
    const out = formatEnvReport(inspectEnv(envWith({ ELEVENLABS_API_KEY: undefined })));
    expect(out).toContain("ElevenLabs voice track");
  });
});

describe("assertEnv", () => {
  it("throws, naming every missing required variable at once", () => {
    expect(() => assertEnv({}, quiet)).toThrow(/ATLAS_PASSCODE/);
    expect(() => assertEnv({}, quiet)).toThrow(/DATABASE_URL/);
    expect(() => assertEnv({}, quiet)).toThrow(/ANTHROPIC_API_KEY/);
  });

  it("returns the report and does not throw when the required set is present", () => {
    const r = assertEnv(envWith(), quiet);
    expect(r.ok).toBe(true);
  });
});
