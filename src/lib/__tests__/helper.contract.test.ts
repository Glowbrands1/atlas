import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { unwrapPc } from "../ledger";

/**
 * The daemon and the server have to agree, and nothing was checking that.
 *
 * Two contract breaks shipped in the Windows port and both were invisible to
 * every other test, because the daemon is a PowerShell file that no TypeScript
 * test imports:
 *
 *   1. /api/helper answers { command: <cmd|null> }. The daemon read the id off
 *      the ENVELOPE instead of off .command, so it never saw any work - while
 *      claimNext() had already marked the row running and fired the heartbeat.
 *      The Devices panel showed green while every call timed out at 90 seconds.
 *      A green light over a dead subsystem is the worst failure shape there is.
 *
 *   2. The daemon returned { exit, text }. unwrapPc reads
 *      { code, stdout, stderr } (see its a.89 comment). Nothing matched, so
 *      unwrapPc handed the raw JSON envelope back as the payload and every
 *      sentinel parser downstream read "no sentinel found" as a successful
 *      empty result - a silent wrong answer, not an error.
 *
 * These assert against the daemon SOURCE rather than a copy of it, so the two
 * cannot drift apart again without a red test.
 */

const DAEMON = readFileSync(join(process.cwd(), "helper", "atlas-helper.ps1"), "utf8");

describe("daemon <-> server contract", () => {
  it("reads the command off .command, not off the envelope", () => {
    // The route returns NextResponse.json({ command: cmd }).
    expect(DAEMON).toContain("$resp.command");
    expect(DAEMON).toMatch(/PSObject\.Properties\.Name -contains 'command'/);
  });

  it("posts results in the shape unwrapPc actually reads", () => {
    expect(DAEMON).toMatch(/return @\{ code = \$exitCode; stdout = .*stderr = /);
    expect(DAEMON).not.toContain("@{ exit = $exit; text =");
  });

  it("unwrapPc understands what the daemon sends", () => {
    // Exactly the envelope submitResult writes: { ok, result: <daemon return> }.
    const fromDaemon = JSON.stringify({
      ok: true,
      result: { code: 0, stdout: "== Atlas\n_CURRENT.md\n", stderr: "" },
    });
    const r = unwrapPc(fromDaemon);
    expect(r.ok).toBe(true);
    expect(r.text).toContain("== Atlas");
    // The bug: without a matching key it returned the whole envelope as text.
    expect(r.text).not.toContain('"ok"');
  });

  it("a non-zero exit with no stdout is reported as a failure, not empty success", () => {
    const failed = JSON.stringify({
      ok: true,
      result: { code: 1, stdout: "", stderr: "Test-Path : Illegal characters in path." },
    });
    const r = unwrapPc(failed);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("Illegal characters");
  });

  it("speaks UTF-8 on the pipe, not just on disk", () => {
    // -Encoding UTF8 on Get-Content fixed the READ; the child's stdout is
    // decoded one step later and was still using the console codepage.
    expect(DAEMON).toContain("$psi.StandardOutputEncoding = [Text.Encoding]::UTF8");
    expect(DAEMON).toContain("$psi.StandardErrorEncoding = [Text.Encoding]::UTF8");
  });

  it("runs commands from a file, never through -Command", () => {
    // -Command re-parses the string and strips the quotes around paths like
    // "$HOME/Documents/Claude Projects".
    expect(DAEMON).toContain("-ExecutionPolicy Bypass -File");
    expect(DAEMON).not.toMatch(/-ExecutionPolicy Bypass -Command " \+/);
  });

  it("confines file operations to the allow-list, on the RESOLVED path", () => {
    // A prefix check on the raw string would let "..\..\Windows" through.
    expect(DAEMON).toContain("[IO.Path]::GetFullPath");
    expect(DAEMON).toMatch(/throw "path is outside the folders/);
  });

  it("refuses credential stores even inside an allowed root", () => {
    // The default allowed root is the whole profile, which contains the
    // daemon's own secret, SSH/cloud keys, .env files and browser password
    // stores. Confined-to-profile is not the same as safe-to-read-every-byte.
    expect(DAEMON).toContain("function Test-Sensitive");
    // Resolve-Safe must actually CALL it, or the list is decoration.
    expect(DAEMON).toMatch(/if \(Test-Sensitive \$full\)/);
    expect(DAEMON).toMatch(/refused: that path is a credential or secret store/);
    // The stores that must be on the list, by the exact form the daemon checks:
    // segment names lowercased, leaf patterns as regex.
    for (const seg of [".atlas-helper", ".ssh", ".aws", ".gnupg"])
      expect(DAEMON, `sensitive segment ${seg}`).toContain(`'${seg}'`);
    expect(DAEMON, "the daemon's own secret file").toContain(".atlas-helper");
    for (const pat of ["\\.env$", "\\.secrets.*", "login data"])
      expect(DAEMON, `sensitive leaf ${pat}`).toContain(pat);
  });
});

describe("browser control", () => {
  it("implements all five actions, including the two that need a WebSocket", () => {
    // tabs/active/open ride the HTTP /json endpoints; text/js need
    // Runtime.evaluate over the per-tab WebSocket, which the HTTP API cannot do.
    for (const a of ['"tabs"', '"active"', '"open"', '"text"', '"js"']) {
      expect(DAEMON).toContain(a);
    }
    expect(DAEMON).toContain("System.Net.WebSockets.ClientWebSocket");
    expect(DAEMON).toContain("Runtime.evaluate");
    // returnByValue, or the result comes back as a remote handle we cannot read.
    expect(DAEMON).toContain("returnByValue");
    expect(DAEMON).not.toContain("does not open yet");
  });

  it("bounds every WebSocket call, so a hung page cannot block the work loop", () => {
    expect(DAEMON).toContain("CancelAfter");
    expect(DAEMON).toMatch(/Wait\(\$timeoutMs\)/);
    expect(DAEMON).toContain("the page did not answer in time");
  });

  it("surfaces a page exception instead of swallowing it", () => {
    expect(DAEMON).toContain("exceptionDetails");
    expect(DAEMON).toContain("the page threw");
  });

  it("says what to do when no browser is listening", () => {
    expect(DAEMON).toContain("--remote-debugging-port");
  });
});
