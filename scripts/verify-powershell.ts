/**
 * Prove the Windows port emits PowerShell that PARSES and, where it is safe,
 * that actually RUNS.
 *
 * Two passes, because the first alone was not enough and shipped bugs:
 *
 *   Pass 1 - parse. Catches an unbalanced brace or a broken quote.
 *   Pass 2 - EXECUTE the read-only builders and fail on a binding error.
 *
 * Pass 2 exists because pass 1 passed a command that could never work:
 *   Get-ChildItem -LiteralPath "$HOME/Claude Projects"/Orion
 * is syntactically perfect and dies at run time with "Second path fragment
 * must not be a drive or UNC name", because PowerShell binds the trailing
 * /Orion as a second positional argument. A parser will never catch that.
 * Only the ones that cannot change anything are run.
 *
 *   npx tsx scripts/verify-powershell.ts
 */
import { spawnSync } from "node:child_process";
import { writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { markerCommand, orionRepoCommand, orionVerifyCommand, nodePathPrelude, orionDirExpr } from "../src/lib/projcheck";
import { renameCommand, readMdCommand, writeMdCommand, revertCommand, worktreeApplyCommand, ORION_FILEURL_FILES } from "../src/lib/projrepair";
import { pcWalkCommand, pcReadCommand, openOnPcCommand } from "../src/lib/ledger";
import { pcSkillsCommand, zipSkillCommand } from "../src/lib/forge";

interface Case {
  name: string;
  cmd: string | null;
  /** Safe to actually run: reads only, changes nothing. */
  run?: boolean;
}

const cases: Case[] = [
  { name: "projcheck.markerCommand", cmd: markerCommand(), run: true },
  { name: "projcheck.orionDirExpr", cmd: `$d = ${orionDirExpr()}; Write-Output "resolved:$d"`, run: true },
  { name: "projcheck.orionRepoCommand", cmd: orionRepoCommand(), run: true },
  { name: "projcheck.orionVerifyCommand", cmd: orionVerifyCommand() },
  { name: "projcheck.nodePathPrelude", cmd: nodePathPrelude(), run: true },
  {
    name: "projrepair.renameCommand",
    cmd: renameCommand('"$HOME/.atlas-helper/scratch-verify"', "Atlas", [
      { from: "05_a b__CURRENT", to: "05_a b" },
      { from: "06_it's here", to: "06_it's here__CURRENT" },
    ]),
    // Safe to run: the scratch folder does not exist, so both guards fail and
    // it prints RENAME_SKIPPED. That is exactly the binding we want to prove.
    run: true,
  },
  { name: "projrepair.readMdCommand", cmd: readMdCommand('"$HOME/.atlas-helper/scratch-verify"', "Atlas"), run: true },
  {
    name: "projrepair.writeMdCommand",
    cmd: writeMdCommand('"$HOME/x"', "Atlas", "**Current:** `a`\n$HOME 'q' \"dq\" & | ; % ^ — ⇄", "20260824T050000Z"),
  },
  { name: "projrepair.revertCommand", cmd: revertCommand('"$HOME/x"', "Atlas", [{ from: "a", to: "b" }], "20260824T050000Z") },
  { name: "ledger.pcWalkCommand", cmd: pcWalkCommand(), run: true },
  { name: "ledger.pcReadCommand", cmd: pcReadCommand("C:/Users/o/Claude Projects/a \"b\" $c's.md") },
  { name: "ledger.openOnPcCommand(pc)", cmd: openOnPcCommand("pc", "C:/Users/o/Docs/a 'b'.md") },
  { name: "ledger.openOnPcCommand(doc)", cmd: openOnPcCommand("doc", "claude/handoff-s54.md") },
  { name: "forge.pcSkillsCommand", cmd: pcSkillsCommand(), run: true },
  { name: "forge.zipSkillCommand", cmd: zipSkillCommand("C:/Users/o", "deploy-notes") },
  // The 16th builder, and the one that was in neither pass. Not run: it does
  // git worktree add / commit against a real repo. Parsed, because it is the
  // longest and most nested string in the codebase and the easiest to break.
  {
    name: "projrepair.worktreeApplyCommand",
    cmd: worktreeApplyCommand({
      branch: "atlas/repair-fileurl",
      slug: "fileurl",
      files: ORION_FILEURL_FILES,
      message: "scripts resolve their root through fileURLToPath",
      stamp: "20260829T120000Z",
    }),
  },
];

const PARSER = `
$src = [Console]::In.ReadToEnd()
$errors = $null
[void][System.Management.Automation.Language.Parser]::ParseInput($src, [ref]$null, [ref]$errors)
if ($errors -and $errors.Count -gt 0) {
  foreach ($e in $errors) { Write-Output ("PARSE_ERROR " + $e.Message) }
  exit 1
}
Write-Output 'PARSE_OK'
`;

/** Binding failures PowerShell reports at run time, which a parser cannot see. */
const RUNTIME_BINDING_ERRORS = [
  "positional parameter cannot be found",
  "Second path fragment must not be",
  "Illegal characters in path",
  "Cannot bind argument",
  "Missing an argument",
  "is not recognized as the name of a cmdlet",
  "Cannot convert",
];

let failed = 0;
console.log("── pass 1: parse ──────────────────────────────────────────");
for (const c of cases) {
  if (c.cmd === null) { console.log(`  SKIP  ${c.name} (returned null)`); continue; }
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", PARSER], {
    input: c.cmd,
    encoding: "utf8",
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  if (out.includes("PARSE_OK")) {
    console.log(`  ok    ${c.name}  (${c.cmd.length} chars)`);
  } else {
    failed++;
    console.log(`  FAIL  ${c.name}\n        ${out.split("\n").slice(0, 3).join("\n        ")}`);
  }
}

console.log("\n── pass 2: execute the read-only ones ─────────────────────");
for (const c of cases) {
  if (!c.run || c.cmd === null) continue;
  const tmp = join(tmpdir(), `atlas-verify-${Date.now()}-${Math.random().toString(36).slice(2)}.ps1`);
  try {
    // BOM, and -File: exactly how the daemon invokes it.
    writeFileSync(tmp, "\uFEFF" + c.cmd, { encoding: "utf8" });
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", tmp], {
      encoding: "utf8",
      timeout: 120_000,
    });
    const all = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const hit = RUNTIME_BINDING_ERRORS.find((e) => all.includes(e));
    if (hit) {
      failed++;
      console.log(`  FAIL  ${c.name}\n        ${hit}\n        ${all.split("\n").find((l) => l.includes(hit))?.trim().slice(0, 150)}`);
    } else {
      const first = (r.stdout ?? "").split("\n").find((l) => l.trim())?.trim().slice(0, 60) ?? "(no output)";
      console.log(`  ok    ${c.name}  -> ${first}`);
    }
  } finally {
    try { unlinkSync(tmp); } catch { /* best effort */ }
  }
}

console.log("");
if (failed) {
  console.log(`${failed} problem(s) found`);
  process.exit(1);
}
console.log(`all ${cases.filter((c) => c.cmd !== null).length} builders parse; the read-only ones also run clean`);
