import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { APP_VERSION, VOICE_BUILD } from "../version";

/**
 * a.69 - the version bump was a manual edit in two files, and the queue has
 * carried "automate the version bump" as a code-quality item for several
 * sessions. Automating the WRITE is the smaller half of the problem: a script
 * only helps the release that remembers to run it. This is the other half,
 * and it is the half that cannot be skipped - the bump gate now runs on every
 * build, so a release where the two numbers disagree cannot reach production.
 *
 * The precedent is a.62: a fact with a shelf life, stated in two places, goes
 * wrong in one of them and nothing notices.
 */

const pkg = JSON.parse(
  readFileSync(new URL("../../../package.json", import.meta.url), "utf8")
) as { version: string };

describe("version numbers", () => {
  it("package.json and APP_VERSION are the same string", () => {
    expect(APP_VERSION).toBe(pkg.version);
  });

  it("APP_VERSION is a 0.9.0-alpha.NN release tag", () => {
    expect(APP_VERSION).toMatch(/^0\.9\.0-alpha\.\d+$/);
  });

  it("VOICE_BUILD carries the same alpha number as APP_VERSION", () => {
    // /api/status returns APP_VERSION and not VOICE_BUILD, so this pair can
    // drift with nothing visible from outside saying so.
    const n = APP_VERSION.split(".").pop();
    expect(VOICE_BUILD).toMatch(new RegExp("^v0\\.9\\.0a" + n + "(-|$)"));
  });

  it("VOICE_BUILD names the session that shipped it", () => {
    expect(VOICE_BUILD).toMatch(/^v0\.9\.0a\d+-s\d+$/);
  });
});
