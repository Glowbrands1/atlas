import { describe, it, expect } from "vitest";
import { worktreeApplyCommand, parseWorktreeResult, ORION_FILEURL_FILES } from "../projrepair";

/**
 * The worktree repair could report "patched and verified" having done neither.
 *
 * $LASTEXITCODE is NOT reset by a command that does not exist - it keeps
 * whatever the previous native command left behind, and upstream of the patch
 * step that is a successful `git rev-parse`. So with node missing, the check
 * `if ($LASTEXITCODE -ne 0) { $patched = $false }` read a stale 0, $patched
 * stayed true, and the run committed an UNPATCHED tree and emitted WT_COMMIT.
 * With pnpm missing, the same stale 0 emitted WT_VERIFY_OK.
 *
 * parseWorktreeResult then returned { ok: true, verify: "ok" } - a confident,
 * specific, false claim about the Owner's code. That is the failure mode worth
 * testing for: not a crash, a lie.
 *
 * This is live rather than theoretical - node is not installed system-wide on
 * this machine.
 */
const opts = {
  branch: "atlas/repair-x",
  slug: "fileurl",
  files: ORION_FILEURL_FILES,
  message: "fix",
  stamp: "20260829T120000Z",
};

describe("worktreeApplyCommand cannot claim work it did not do", () => {
  const cmd = worktreeApplyCommand(opts);

  it("checks node exists before claiming to patch", () => {
    expect(cmd).toContain("Get-Command node");
    expect(cmd).toContain("WT_NO_NODE");
    // and gives up cleanly rather than falling through to commit
    expect(cmd.indexOf("WT_NO_NODE")).toBeLessThan(cmd.indexOf("$patched = $true"));
  });

  it("checks pnpm exists before claiming to verify", () => {
    expect(cmd).toContain("Get-Command pnpm");
    expect(cmd).toContain("WT_NO_RUNNER");
  });

  it("resets $LASTEXITCODE immediately before every native call it judges", () => {
    // Without this the value read afterwards may have come from any earlier
    // command - which is exactly how the false success happened.
    const resets = cmd.match(/\$global:LASTEXITCODE = 0/g) ?? [];
    expect(resets.length).toBeGreaterThanOrEqual(2);
    expect(cmd.indexOf("$global:LASTEXITCODE = 0")).toBeLessThan(cmd.indexOf("node -e"));
  });
});

describe("parseWorktreeResult reports honestly", () => {
  it("treats a missing node as a failure, not a success", () => {
    const r = parseWorktreeResult("WT_BASE abc12345\nWT_NO_NODE\nWT_DONE");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/node/i);
  });

  it("does not call an unverified commit verified", () => {
    // The commit really happened; the verification really did not.
    const r = parseWorktreeResult("WT_BASE abc12345\nWT_COMMIT def67890\nWT_NO_RUNNER\nWT_DONE");
    expect(r.ok).toBe(true);
    expect(r.commit).toBe("def67890");
    expect(r.verify).toBe("unknown"); // "ok" here would be the lie
  });

  it("still reads a real success as a success", () => {
    const r = parseWorktreeResult("WT_BASE abc12345\nWT_COMMIT def67890\nWT_VERIFY_OK\nall good\nWT_DONE");
    expect(r.ok).toBe(true);
    expect(r.verify).toBe("ok");
  });

  it("still reads a real verify failure as a failure", () => {
    const r = parseWorktreeResult("WT_BASE abc\nWT_COMMIT def\nWT_VERIFY_FAIL\n3 tests failed\nWT_DONE");
    expect(r.verify).toBe("fail");
  });
});
