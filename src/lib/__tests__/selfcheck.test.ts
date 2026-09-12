import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * s08. The regression these tests exist to prevent is not a crash — it is two
 * self-checks disagreeing while both report success.
 *
 * On 2026-09-05 Owner asked ATLAS to check herself. Dave answered "all-clear,
 * 100/100, 13 checks passed" and run_diagnostics answered "3 failures", in the
 * same reply. Dave had no GitHub check at all and graded the missing deploy
 * token as "info", which docks no points. So the tests below pin two
 * properties:
 *
 *   1. The three checks are defined ONCE and both callers run that one
 *      definition. A future edit to Dave cannot reintroduce a second opinion.
 *   2. An unconfigured capability that ATLAS actively offers is never "info".
 *      Info does not affect Dave's score, and a grade that cannot go down is
 *      not a grade.
 */

const SRC = (...p: string[]) =>
  readFileSync(fileURLToPath(new URL("../../" + p.join("/"), import.meta.url)), "utf8");

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
});

describe("one definition, two callers", () => {
  it("Dave runs the shared checks rather than its own copy", () => {
    const dave = SRC("lib", "dave.ts");
    expect(dave).toContain('from "./selfcheck"');
    expect(dave).toContain("runSelfChecks()");
  });

  it("run_diagnostics runs the same shared checks", () => {
    const tools = SRC("lib", "tools.ts");
    expect(tools).toContain('from "./selfcheck"');
    expect(tools).toContain("runSelfChecks()");
  });

  it("neither caller probes GitHub or the deploy hook on its own any more", () => {
    // The exact shape of the old drift: each file deciding for itself what
    // "the deploy hook is fine" means.
    const dave = SRC("lib", "dave.ts");
    expect(dave).not.toContain("deployAvailable()");
    expect(dave).not.toMatch(/listFiles\(/);
  });

  it("Dave is still read-only, with the new checks folded in", () => {
    const dave = SRC("lib", "dave.ts");
    expect(dave).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
    expect(dave).not.toMatch(/db\.(insert|update|delete)\(/);
  });
});

describe("an unconfigured capability is never scored as 'info'", () => {
  it("no deploy token is a warn, and says what to do", async () => {
    delete process.env.VERCEL_TOKEN;
    delete process.env.VERCEL_PROJECT_ID;
    const { checkDeploy } = await import("../selfcheck");
    const c = checkDeploy();
    expect(c.status).toBe("warn");
    expect(c.detail).toMatch(/VERCEL_TOKEN/);
    expect(c.fix).toBeTruthy();
  });

  it("no GitHub token is a warn naming the broken promise", async () => {
    delete process.env.GITHUB_TOKEN;
    const { checkSelfEdit } = await import("../selfcheck");
    const c = await checkSelfEdit();
    expect(c.status).toBe("warn");
    expect(c.detail).toMatch(/GITHUB_TOKEN/);
    expect(c.fix).toBeTruthy();
  });

  it("a GitHub token that is set but rejected is a FAIL, not a warn", async () => {
    // The case a presence check cannot see: an expired or wrongly-scoped
    // token reads as "configured" and every self-edit still fails.
    process.env.GITHUB_TOKEN = "ghp_expired";
    vi.doMock("../github", () => ({
      listFiles: vi.fn().mockRejectedValue(new Error("401 Bad credentials")),
    }));
    const { checkSelfEdit } = await import("../selfcheck");
    const c = await checkSelfEdit();
    expect(c.status).toBe("fail");
    expect(c.detail).toMatch(/401|credentials/i);
  });

  it("a working GitHub token is ok and reports what it read", async () => {
    process.env.GITHUB_TOKEN = "ghp_good";
    vi.doMock("../github", () => ({
      listFiles: vi.fn().mockResolvedValue({ ref: "main", files: new Array(362).fill("f") }),
    }));
    const { checkSelfEdit } = await import("../selfcheck");
    const c = await checkSelfEdit();
    expect(c.status).toBe("ok");
    expect(c.detail).toContain("362");
  });
});

describe("the council reports whether it is actually a council", () => {
  it("no outside seat is a warn that names the Devil's Advocate consequence", async () => {
    vi.doMock("../providers", () => ({
      providerStatus: () => [{ id: "anthropic", available: true }],
    }));
    const { checkCouncil } = await import("../selfcheck");
    const c = checkCouncil();
    expect(c.status).toBe("warn");
    expect(c.detail).toMatch(/Devil's Advocate/);
  });

  it("an outside seat is ok and names it", async () => {
    vi.doMock("../providers", () => ({
      providerStatus: () => [
        { id: "anthropic", available: true },
        { id: "openai", available: true },
      ],
    }));
    const { checkCouncil } = await import("../selfcheck");
    const c = checkCouncil();
    expect(c.status).toBe("ok");
    expect(c.detail).toContain("openai");
  });
});
