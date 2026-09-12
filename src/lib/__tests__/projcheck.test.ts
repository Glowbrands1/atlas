import { describe, it, expect } from "vitest";
import {
  catchupNeedsPc,
  catchupWindowOpen,
  markerCommand,
  markerFindings,
  overallStatus,
  parseMarkerReport,
  parseOrionRepo,
  projCheckDueFrom,
  orionRepoCommand,
  orionRepoFindings,
  orionVerifyCommand,
  orionVerifyFindings,
  PROJECTS,
} from "../projcheck";
import { PROJECT_ROOT } from "../ledger";
import type { StepResult } from "../checkup/shared";

/**
 * a.106 - the headless project checks' pure half (build queue item 5A).
 * The parsers are tested on the exact text shapes the PC commands emit,
 * including the failure shapes: a missing folder, a two-current split
 * (the s56 live defect), a dirty repo, a verify run with no sentinel.
 */

const MARKER_TEXT = [
  "== Acme",
  "01_old",
  "06_2026-08-18__acme__CURRENT",
  "-- MD",
  "Current: 06_2026-08-18__acme__CURRENT (S39-S41 filed inside)",
  "-- END",
  "== Atlas",
  "06_backup",
  "07_v0.9.0-a88_2026-08-23__ledger-sources__CURRENT",
  "-- MD",
  "The current version is 07_v0.9.0-a88.",
  "-- END",
  "== Orion",
  "03_old",
  "04_2026-08-19__vector-live__CURRENT (live repo)",
  "-- MD",
  "04_ is current.",
  "-- END",
].join("\n");

describe("marker report", () => {
  it("parses three healthy projects", () => {
    const r = parseMarkerReport(MARKER_TEXT);
    expect(r).toHaveLength(3);
    expect(r.map((x) => x.project)).toEqual(["Acme", "Atlas", "Orion"]);
    for (const rep of r) {
      expect(rep.missing).toBe(false);
      expect(rep.currents).toHaveLength(1);
      expect(markerFindings(rep)).toEqual([]);
    }
  });

  it("a __CURRENT marker mid-name still counts (the live-repo suffix)", () => {
    const vec = parseMarkerReport(MARKER_TEXT)[2];
    expect(vec.currents[0]).toContain("(live repo)");
  });

  it("two currents is a high finding - worse than none", () => {
    const text = "== Atlas\n06_a__CURRENT\n07_b__CURRENT\n-- MD\n07_b is current\n-- END";
    const f = markerFindings(parseMarkerReport(text)[0]);
    expect(f.some((x) => x.severity === "high" && /2 folders/.test(x.text))).toBe(true);
  });

  it("zero currents is a medium finding", () => {
    const text = "== Atlas\n06_a\n07_b\n-- MD\nwhatever\n-- END";
    const f = markerFindings(parseMarkerReport(text)[0]);
    expect(f.some((x) => x.severity === "medium" && /No folder/.test(x.text))).toBe(true);
  });

  it("legacy __NEWEST is flagged low", () => {
    const text = "== Atlas\n06_a__NEWEST\n07_b__CURRENT\n-- MD\n07_b\n-- END";
    const f = markerFindings(parseMarkerReport(text)[0]);
    expect(f.some((x) => x.severity === "low" && /__NEWEST/.test(x.text))).toBe(true);
  });

  it("_CURRENT.md naming a different version is a medium finding", () => {
    const text = "== Atlas\n06_a\n07_b__CURRENT\n-- MD\nThe current version is 06_a.\n-- END";
    const f = markerFindings(parseMarkerReport(text)[0]);
    expect(f.some((x) => x.severity === "medium" && /_CURRENT\.md/.test(x.text))).toBe(true);
  });

  it("a missing folder parses and reports", () => {
    const r = parseMarkerReport("== Acme MISSING\n== Atlas\n07__CURRENT\n-- MD\n07\n-- END");
    expect(r[0]).toMatchObject({ project: "Acme", missing: true });
    expect(markerFindings(r[0])[0].severity).toBe("medium");
  });
});

describe("orion repo", () => {
  it("parses a clean repo to zero findings", () => {
    const s = parseOrionRepo("VREPO_HEAD abcd1234\nVREPO_BRANCH master\nVREPO_DIRTY 0\nVREPO_AHEAD 0");
    expect(s).toMatchObject({ found: true, head: "abcd1234", dirty: 0, ahead: "0" });
    expect(orionRepoFindings(s)).toEqual([]);
  });

  it("a dirty tree and unpushed commits are medium findings", () => {
    const s = parseOrionRepo(
      "VREPO_HEAD abcd1234\nVREPO_BRANCH master\nVREPO_DIRTY 2\n M src/app.js\n?? notes.txt\nVREPO_AHEAD 3"
    );
    expect(s.dirty).toBe(2);
    expect(s.dirtySample).toHaveLength(2);
    const f = orionRepoFindings(s);
    expect(f.filter((x) => x.severity === "medium")).toHaveLength(2);
  });

  it("a missing repo is a medium finding", () => {
    const f = orionRepoFindings(parseOrionRepo("VREPO_MISSING"));
    expect(f[0].severity).toBe("medium");
  });
});

describe("orion verify sentinels", () => {
  it("OK means no findings, and the runner used is recorded", () => {
    const r = orionVerifyFindings("VVERIFY_RUNNER npm\nVVERIFY_OK\nall 129 tests passed");
    expect(r.findings).toEqual([]);
    expect(r.runner).toBe("npm");
  });
  it("FAIL carries the log tail as evidence, high severity", () => {
    const r = orionVerifyFindings("VVERIFY_RUNNER pnpm\nVVERIFY_FAIL\nTest failed: contracts mismatch at line 4");
    expect(r.findings[0].severity).toBe("high");
    expect(r.findings[0].evidence).toContain("contracts mismatch");
  });
  it("no runner reachable is a skip, not a red", () => {
    const r = orionVerifyFindings("VVERIFY_NO_RUNNER");
    expect(r.skip).toBe(true);
  });
  it("no sentinel at all is a skip - result unknown, never invented", () => {
    const r = orionVerifyFindings("zsh: command not found: something");
    expect(r.skip).toBe(true);
  });
});

function g(status: StepResult["status"]): StepResult {
  return { id: "x", title: "x", status, findings: [], metrics: {}, repaired: [], ms: 1 };
}

describe("roll-up and due", () => {
  it("any fail is red; a warn or skip is amber; all pass is green", () => {
    expect(overallStatus([g("pass"), g("fail")])).toBe("red");
    expect(overallStatus([g("pass"), g("warn")])).toBe("amber");
    expect(overallStatus([g("pass"), g("skip")])).toBe("amber");
    expect(overallStatus([g("pass"), g("pass")])).toBe("green");
  });

  it("nightly due follows the Central calendar date", () => {
    const now = new Date("2026-08-23T16:00:00Z");
    expect(projCheckDueFrom(null, now)).toBe(true);
    expect(projCheckDueFrom(new Date("2026-08-23T11:05:00Z"), now)).toBe(false);
    expect(projCheckDueFrom(new Date("2026-08-22T11:05:00Z"), now)).toBe(true);
  });
});

describe("commands", () => {
  it("every PC path with a space is quoted", () => {
    for (const cmd of [markerCommand(), orionRepoCommand(), orionVerifyCommand()]) {
      // Derived from PROJECT_ROOT, not hardcoded: ATLAS_PROJECTS_DIR can move
      // the location, and pinning the literal here made the Vercel build fail
      // the moment that env var was set. What must hold is that the root is
      // QUOTED wherever it appears, because every real value has a space in it.
      expect(cmd).toContain(`"$HOME/${PROJECT_ROOT}"`);
      const bare = new RegExp("\\$HOME/" + PROJECT_ROOT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + '[^"]');
      expect(cmd).not.toMatch(bare);
    }
  });
  it("verify builds its PATH from where node really lives (a.107) and never edits the repo", () => {
    const cmd = orionVerifyCommand();
    // Same a.107 finding, Windows locations: a service-launched PowerShell does
    // not inherit a per-user PATH set after it started, so node is hunted for.
    expect(cmd).toContain("nodejs");
    expect(cmd).toContain("$env:LOCALAPPDATA");
    expect(cmd.indexOf("$env:Path")).toBeLessThan(cmd.indexOf("Get-Command pnpm"));
    expect(cmd).toContain("VVERIFY_NO_RUNNER"); // npm fallback, honest skip when neither resolves
    // a.108: the verify script calls pnpm INTERNALLY, so the whole process tree
    // needs a real `pnpm`. On Windows that means a .cmd shim - a shell script
    // would not be executed by a child process resolving "pnpm" on PATH.
    expect(cmd).toContain("corepack pnpm");
    expect(cmd).toContain("pnpm.cmd");
    expect(cmd).toContain("atlas-pnpm-shim");
    expect(cmd.indexOf("-not (Get-Command pnpm")).toBeLessThan(cmd.indexOf("atlas-pnpm-shim"));
    for (const c of [markerCommand(), orionRepoCommand(), orionVerifyCommand()])
      expect(c).not.toMatch(/\bRemove-Item\b|\brm\b|\bgit push\b|\bgit commit\b|\bgit checkout\b/);
  });
  it("the project list is the three real projects", () => {
    expect([...PROJECTS]).toEqual(["Acme", "Orion", "ATLAS"]);
  });
});

describe("the beat catch-up window (a.112)", () => {
  it("opens at 11:05 UTC - five minutes' grace for the pulse's slot - and stays open", () => {
    expect(catchupWindowOpen(new Date("2026-08-24T05:30:00Z"))).toBe(false); // Central midnight-ish: due, but wait for morning
    expect(catchupWindowOpen(new Date("2026-08-24T11:04:59Z"))).toBe(false);
    expect(catchupWindowOpen(new Date("2026-08-24T11:05:00Z"))).toBe(true);
    expect(catchupWindowOpen(new Date("2026-08-24T19:00:00Z"))).toBe(true);
  });
  it("waits for the PC until afternoon, then a degraded board beats no board", () => {
    expect(catchupNeedsPc(new Date("2026-08-24T11:10:00Z"))).toBe(true);
    expect(catchupNeedsPc(new Date("2026-08-24T19:59:00Z"))).toBe(true);
    expect(catchupNeedsPc(new Date("2026-08-24T20:00:00Z"))).toBe(false);
  });
});
