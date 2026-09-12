import { describe, it, expect } from "vitest";
import {
  AUTO_CODES,
  IMMOVABLE,
  PROTECTED_GATES,
  ORION_FILEURL_FILES,
  classify,
  findingRan,
  markerActions,
  parseWorktreeResult,
  pickCurrent,
  planRepairs,
  renameCommand,
  revertCommand,
  rewriteCurrentMd,
  worktreeApplyCommand,
  writeMdCommand,
  HEREDOC,
} from "../projrepair";
import { markerFindings, parseMarkerReport, type StoredCheck } from "../projcheck";
import type { StepResult, Finding } from "../checkup/shared";

/**
 * a.109 - the repair policy's pure half (build queue item 5B). The policy
 * is tested on the exact findings part A emits: a marker split is auto, a
 * failing verify on the live repo is a proposal with a patch, a dirty tree
 * is left alone, an ATLAS google failure is a diagnosis, a Acme site 500 is
 * never touched. The marker recipe is tested on the s56 split shape and on
 * the one folder it must never rename (the Orion live repo).
 */

function gate(id: string, findings: Finding[], status: StepResult["status"] = "warn"): StepResult {
  return { id, title: id, status, findings, metrics: {}, repaired: [], ms: 1 };
}

function check(project: string, gates: StepResult[]): StoredCheck {
  return { id: 1, project, startedAt: "2026-08-24T05:00:00Z", finishedAt: null, status: "amber", gates };
}

describe("classify - the policy", () => {
  it("auto-repairs a marker split (reversible, folder rename only)", () => {
    const f: Finding = { severity: "high", text: "2 folders carry __CURRENT", evidence: "a · b", code: "marker-split" };
    const p = classify("Acme", gate("markers", [f]), f);
    expect(p?.mode).toBe("auto");
    expect(p?.plan).toEqual({ kind: "markers", gate: "markers", code: "marker-split" });
    for (const code of ["marker-newest", "marker-md-stale", "marker-none"]) expect(AUTO_CODES.has(code)).toBe(true);
  });

  it("proposes the fileURLToPath patch for Orion's %20 verify failure - never applies it", () => {
    const f: Finding = {
      severity: "high",
      text: "Orion's own verify suite fails.",
      evidence: "ENOENT: no such file or directory, scandir '/Users/owner/Documents/Claude%20Projects/Orion/04'",
      code: "orion-verify-fail",
    };
    const p = classify("Orion", gate("verify", [f], "fail"), f);
    expect(p?.mode).toBe("proposed");
    expect(p?.plan.kind).toBe("orion-worktree");
    expect(p?.plan.branch).toBe("atlas/repair-check-syntax-path");
    expect(p?.next).toMatch(/git merge/);
    expect(ORION_FILEURL_FILES[0].replace).toContain("fileURLToPath(root)");
  });

  it("a verify failure without the %20 signature is a diagnosis, not a patch", () => {
    const f: Finding = { severity: "high", text: "Orion's own verify suite fails.", evidence: "tests/x.test.js failed", code: "orion-verify-fail" };
    const p = classify("Orion", gate("verify", [f], "fail"), f);
    expect(p?.mode).toBe("manual");
    expect(p?.diagnosis).toMatch(/Never auto-repaired/);
  });

  it("leaves a dirty live tree alone (medium on a protected gate → no row)", () => {
    const f: Finding = { severity: "medium", text: "7 uncommitted changes", evidence: "M a", code: "orion-dirty" };
    expect(classify("Orion", gate("repo", [f]), f)).toBeNull();
    expect(PROTECTED_GATES.has("repo")).toBe(true);
  });

  it("never auto-repairs ATLAS's own gates - a google failure is a diagnosis", () => {
    const f: Finding = { severity: "high", text: "refresh token dead", evidence: "invalid_grant" };
    const p = classify("ATLAS", gate("google", [f], "fail"), f);
    expect(p?.mode).toBe("manual");
    expect(p?.code).toBe("google-high");
  });

  it("never auto-repairs a site or deploy finding, whatever the code says", () => {
    const f: Finding = { severity: "high", text: "https://acme.example.com/ answered 500.", evidence: "", code: "site-status" };
    const p = classify("Acme", gate("site", [f], "fail"), f);
    expect(p?.mode).toBe("manual");
    expect(p?.diagnosis).toMatch(/deploys/);
  });

  it("low findings without a recipe make no row (they already show on the check)", () => {
    const f: Finding = { severity: "low", text: "weather" };
    expect(classify("Acme", gate("health", [f]), f)).toBeNull();
    expect(classify("ATLAS", gate("providers", [f]), f)).toBeNull();
  });

  it("planRepairs skips skipped gates and keeps project order", () => {
    const split: Finding = { severity: "high", text: "split", evidence: "x", code: "marker-split" };
    const plans = planRepairs([
      check("Acme", [gate("markers", [split]), gate("ci", [{ severity: "high", text: "red", code: "ci-fail" }], "skip")]),
      check("ATLAS", [gate("markers", [split])]),
    ]);
    expect(plans.map((p) => `${p.project}:${p.mode}`)).toEqual(["Acme:auto", "ATLAS:auto"]);
  });

  it("every plan carries its gate id, so resolution can tell ran from skipped (a.112)", () => {
    const verify: Finding = { severity: "high", text: "fail", evidence: "Claude%20Projects", code: "orion-verify-fail" };
    const google: Finding = { severity: "high", text: "token dead" };
    expect(classify("Orion", gate("verify", [verify], "fail"), verify)?.plan.gate).toBe("verify");
    expect(classify("ATLAS", gate("google", [google], "fail"), google)?.plan.gate).toBe("google");
  });
});

describe("findingRan - a skipped gate resolves nothing (a.112)", () => {
  const f: Finding = { severity: "high", text: "fail", code: "orion-verify-fail" };
  it("a board whose gate was skipped cannot resolve the row", () => {
    // The exact first-degraded-night shape: verify skipped for clock, the
    // queued proposal's finding absent - the row must survive.
    const c = check("Orion", [gate("site", []), gate("verify", [], "skip"), gate("markers", [])]);
    expect(findingRan(c, "verify")).toBe(false);
  });
  it("a board whose gate ran (finding gone) can resolve it", () => {
    const c = check("Orion", [gate("verify", [], "pass")]);
    expect(findingRan(c, "verify")).toBe(true);
  });
  it("a gate that ran and still finds the defect keeps the row via the live set - findingRan only answers 'did it run'", () => {
    const c = check("Orion", [gate("verify", [f], "fail")]);
    expect(findingRan(c, "verify")).toBe(true);
  });
  it("no check for the project resolves nothing; a legacy row with no gate id needs a fully-run board", () => {
    expect(findingRan(undefined, "verify")).toBe(false);
    expect(findingRan(check("Orion", [gate("site", []), gate("verify", [], "skip")]), null)).toBe(false);
    expect(findingRan(check("Orion", [gate("site", []), gate("verify", [], "pass")]), null)).toBe(true);
  });
});

const SPLIT_TEXT = [
  "== Atlas",
  "05_v0.9.0-a49_2026-08-20__atlas-repo-a49.zip__CURRENT",
  "07_v0.9.0-a88_2026-08-23__ledger-sources__CURRENT",
  "_CURRENT.md",
  "-- MD",
  "# Atlas — which one is current",
  "",
  "**Current:** `07_v0.9.0-a88_2026-08-23__ledger-sources__CURRENT`",
  "-- END",
].join("\n");

describe("markerActions - the marker recipe", () => {
  it("keeps the highest-numbered folder and strips the marker from the other", () => {
    const rep = parseMarkerReport(SPLIT_TEXT)[0];
    expect(markerFindings(rep).some((f) => f.code === "marker-split")).toBe(true);
    const a = markerActions(rep);
    expect(a.keep).toBe("07_v0.9.0-a88_2026-08-23__ledger-sources__CURRENT");
    expect(a.renames).toEqual([
      { from: "05_v0.9.0-a49_2026-08-20__atlas-repo-a49.zip__CURRENT", to: "05_v0.9.0-a49_2026-08-20__atlas-repo-a49.zip" },
    ]);
    expect(a.rewriteMd).toBe(false);
  });

  it("the live repo keeps the marker and is never renamed, even when a higher number is also marked", () => {
    const rep = parseMarkerReport(
      "== Orion\n04_2026-08-19__vector-live__CURRENT (live repo)\n05_2026-08-24__scratch__CURRENT\n-- MD\n**Current:** `04_2026-08-19__vector-live__CURRENT (live repo)`\n-- END"
    )[0];
    const a = markerActions(rep);
    expect(a.keep).toMatch(/live repo/);
    expect(IMMOVABLE.test(a.keep!)).toBe(true);
    expect(a.renames).toEqual([{ from: "05_2026-08-24__scratch__CURRENT", to: "05_2026-08-24__scratch" }]);
  });

  it("strips a legacy __NEWEST and flags the md when it names the wrong version", () => {
    const rep = parseMarkerReport("== Acme\n05_old__NEWEST\n06_new__CURRENT\n-- MD\n**Archive current:** `05_old`\n-- END")[0];
    const a = markerActions(rep);
    expect(a.renames).toEqual([{ from: "05_old__NEWEST", to: "05_old" }]);
    expect(a.rewriteMd).toBe(true);
  });

  it("pickCurrent chooses the newest numbered folder, never 99_ or a file", () => {
    expect(pickCurrent(["01_a", "02b_b", "99_backups__X", "03_c.zip", "_CURRENT.md", "03_c"])).toBe("03_c");
    expect(pickCurrent(["_CURRENT.md", "99_backups"])).toBeNull();
  });
});

describe("rewriteCurrentMd", () => {
  const md = "# Acme — which one is current\n\n**Archive current:** `05_old`\n*Aug 21.*\n\n## Order\n| 06 | x |\n";
  it("replaces the Current line, keeps the Owner's text, appends one dated ATLAS line", () => {
    const out = rewriteCurrentMd(md, "06_new__CURRENT", ["05_old__CURRENT"], "2026-08-24");
    expect(out).toContain("**Archive current:** `06_new__CURRENT`");
    expect(out).not.toContain("`05_old`\n");
    expect(out).toContain("## Order\n| 06 | x |");
    expect(out).toMatch(/Updated 2026-08-24 by ATLAS \(marker repair\)/);
    expect(out).toContain("removed from `05_old__CURRENT`");
  });

  it("inserts a Current line after the H1 when the file has none", () => {
    const out = rewriteCurrentMd("# Atlas\n\nsome prose\n", "07_x__CURRENT", [], "2026-08-24");
    expect(out.startsWith("# Atlas\n\n**Current:** `07_x__CURRENT`\n")).toBe(true);
  });
});

describe("shell commands", () => {
  it("rename is guarded (source exists, target does not) and ends in a sentinel", () => {
    const c = renameCommand("$HOME/x", "Atlas", [{ from: "05_a b__CURRENT", to: "05_a b" }]);
    // The guard is the point: rename only when the source exists AND the
    // destination does not, so a repeat run is a no-op rather than a clobber.
    expect(c).toContain("Test-Path -LiteralPath");
    expect(c).toContain("-and -not (Test-Path -LiteralPath");
    expect(c).toContain("Move-Item -LiteralPath");
    expect(c).toContain("'05_a b__CURRENT'"); // the space survives quoting
    expect(c).toContain("RENAMED 05_a b__CURRENT -> 05_a b");
    expect(c).toContain("RENAME_SKIPPED");
    expect(c.endsWith("Write-Output RENAME_DONE")).toBe(true);
  });

  it("the md write backs the old file up first and cannot mangle the content", () => {
    const content = "**Current:** `a`\n$HOME `not expanded` 'quoted' \"dquoted\"";
    const c = writeMdCommand("$HOME/x", "Atlas", content, "20260824T050000Z");
    expect(c).toContain("repair-backups");
    expect(c).toContain("_CURRENT.md.20260824T050000Z");
    expect(c).toContain("Copy-Item -LiteralPath");

    // The POSIX version fenced content in a quoted heredoc, and had to defuse
    // the sentinel if it ever appeared in the content itself. The Windows
    // version base64-encodes instead, so there is no delimiter to collide with
    // and no escaping rule to get wrong. Assert the ROUND TRIP rather than the
    // encoding: what lands on disk must be byte-identical to what went in,
    // backticks, dollar signs, quotes and all.
    const m = c.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/);
    expect(m).toBeTruthy();
    expect(Buffer.from(m![1], "base64").toString("utf8")).toBe(content);
    expect(c).not.toContain(HEREDOC);
    expect(c.trim().endsWith("Write-Output MD_WRITTEN")).toBe(true);
  });

  it("revert plays the renames backwards and restores the md backup", () => {
    const c = revertCommand('"$HOME/x"', "Atlas", [{ from: "05_a__CURRENT", to: "05_a" }], "S");
    expect(c.indexOf("'05_a'")).toBeLessThan(c.indexOf("'05_a__CURRENT'"));
    expect(c).toContain("_CURRENT.md.S");
    expect(c).toContain("MD_RESTORED");
  });

  it("the worktree apply never touches the checkout, commits on the repair branch, never merges", () => {
    const c = worktreeApplyCommand({ branch: "atlas/repair-x", slug: "repair-x", files: ORION_FILEURL_FILES, message: "m", stamp: "S" });
    expect(c).toContain("git worktree add");
    expect(c).toContain("-b atlas/repair-x");
    expect(c).toContain("git add -- 'scripts/check-syntax.mjs'");
    expect(c).not.toContain("git add -A");
    expect(c).toContain("pnpm run verify");
    expect(c).toContain("git worktree remove");
    expect(c).not.toMatch(/git (merge|push|checkout live|reset)/);
    expect(c).toContain("scripts/check-syntax.mjs");
  });
});

describe("parseWorktreeResult", () => {
  it("reads a good run", () => {
    const r = parseWorktreeResult("WT_BASE 01ff5d9a\nPATCHED scripts/check-syntax.mjs\nWT_COMMIT abcd1234\nWT_VERIFY_OK\nsyntax-config-ok (91 JavaScript files)\nWT_DONE");
    expect(r).toMatchObject({ ok: true, base: "01ff5d9a", commit: "abcd1234", verify: "ok" });
    expect(r.tail).toContain("syntax-config-ok");
  });
  it("a verify failure is still a commit on the branch, reported honestly", () => {
    const r = parseWorktreeResult("WT_BASE 1\nPATCHED x\nWT_COMMIT 2\nWT_VERIFY_FAIL\nboom\nWT_DONE");
    expect(r.ok).toBe(true);
    expect(r.verify).toBe("fail");
    expect(r.tail).toBe("boom");
  });
  it("an anchor that does not match exactly once refuses", () => {
    const r = parseWorktreeResult("WT_BASE 1\nPATCH_ANCHOR 0 scripts/check-syntax.mjs\nWT_PATCH_FAIL\nWT_DONE");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/exactly once/);
  });
  it("a missing repo or a failed worktree add is an error, not a crash", () => {
    expect(parseWorktreeResult("WT_MISSING").ok).toBe(false);
    expect(parseWorktreeResult("WT_ADD_FAIL").error).toMatch(/worktree add/);
  });
});
