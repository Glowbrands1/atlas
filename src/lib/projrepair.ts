import { db } from "@/db";
import { sql } from "drizzle-orm";
import { runOnPc } from "./helper";
import { ensureLedgerSchema, entryHash, unwrapPc } from "./ledger";
import { textOwner } from "./messaging";
import { centralDateStr } from "./dates";
import {
  CLAUDE_PROJECTS_DIR,
  PC_STEP_TIMEOUT_MS,
  ORION_VERIFY_MAX_MS,
  catchupNeedsPc,
  catchupWindowOpen,
  claimNightly,
  latestChecks,
  pcAlive,
  markerFindings,
  nodePathPrelude,
  projCheckDue,
  readMarkers,
  runProjectChecks,
  orionDirExpr,
  type MarkerReport,
  type ProjectName,
  type StoredCheck,
} from "./projcheck";
import type { Finding, StepResult } from "./checkup/shared";

/**
 * a.109 - Projects, part B: the repair policy (build queue item 5B).
 *
 * Part A finds; this decides what ATLAS may do about it, does the safe part
 * herself, and stages the rest for the Owner's one click. The policy, in the Owner's
 * words: repair on her own ONLY what is reversible and low/medium -
 * version-marker splits, a stale _CURRENT.md, a legacy __NEWEST, a folder
 * with no marker. Every repair is recorded before it runs (what will
 * change, from what, to what), verified after it runs (the marker gate is
 * re-read and must come back clean), and written to the Ledger. Anything
 * high or critical, or touching auth, data, deploys, a live repo or a
 * Acme case, is NEVER auto-repaired: ATLAS writes the diagnosis and - when
 * she has a recipe - the proposed patch, queues it on /projects with an
 * Apply button, and texts the Owner.
 *
 * Apply for a live-repo patch means: a git WORKTREE off the live branch
 * (the Owner's checkout and its seven uncommitted files are never touched), the
 * files written, the project's own verify suite run there, one commit on
 * `atlas/repair-<slug>` - and never a merge. Merging stays the Owner's.
 *
 * Everything that decides something is pure and exported: the policy
 * (classify), the marker plan (which folder keeps the marker, which loses
 * it), the _CURRENT.md rewrite, the sentinel parsers. The PC is the edge.
 */

export type RepairMode = "auto" | "proposed" | "manual";
export type RepairStatus = "planned" | "applied" | "failed" | "queued" | "applied_by_owner" | "declined" | "reverted" | "resolved";

/** Gates whose findings are never auto-repaired, whatever the severity. */
export const PROTECTED_GATES = new Set(["auth", "secrets", "db", "deploys", "google", "health", "ci", "verify", "repo", "site"]);

export const AUTO_CODES = new Set(["marker-split", "marker-newest", "marker-md-stale", "marker-none"]);

/** Names the marker repair must never rename (preference §4: live repos stay put). */
export const IMMOVABLE = /live repo|orion-live|Acme Workspace/i;

export const REPAIR_BUDGET_MS = 90_000;
export const BACKUP_DIR = '"$HOME/.atlas-helper/repair-backups"';
export const WORKTREE_DIR = '"$HOME/.atlas-helper/worktrees"';

export interface RepairPlan {
  project: ProjectName;
  code: string;
  mode: RepairMode;
  severity: string;
  title: string;
  diagnosis: string;
  fingerprint: string;
  /** Recipe-specific data the executor reads. */
  plan: Record<string, unknown>;
  /** What the Owner does if they want it undone, or what the patch touches. */
  next?: string;
}

// ── Pure: policy ────────────────────────────────────────────────────────

/**
 * One finding → what ATLAS may do. Returns null when the finding is already
 * visible on the check and nothing here adds to it (low/medium with no
 * recipe): a row that only restates a finding is noise.
 */
export function classify(project: ProjectName, gate: StepResult, f: Finding): RepairPlan | null {
  const code = f.code ?? `${gate.id}-${f.severity}`;
  const fp = `${project}|${code}|${(f.evidence ?? "").slice(0, 160)}`;
  const base = { project, code, severity: f.severity, fingerprint: fp, title: f.text.slice(0, 160), diagnosis: diagnose(project, gate, f) };

  // A live-repo defect ATLAS has a recipe for: Orion's scripts resolve their
  // root from import.meta.url without fileURLToPath, so a path with spaces
  // (Claude Projects) reaches readdir as %20 (s60, queue §3).
  if (code === "orion-verify-fail" && /%20|ENOENT.*Claude%20Projects/.test(f.evidence ?? "")) {
    return {
      ...base,
      mode: "proposed",
      title: "Orion: check-syntax resolves its root as a %20-encoded path",
      plan: { kind: "orion-worktree", gate: gate.id, branch: "atlas/repair-check-syntax-path", files: ORION_FILEURL_FILES },
      next: 'On the PC, in orion-live: git merge atlas/repair-check-syntax-path (then push). ATLAS never merges into live.',
    };
  }

  const protectedGate = PROTECTED_GATES.has(gate.id) || (project === "ATLAS" && gate.id !== "markers");
  const severe = f.severity === "high" || f.severity === "critical";
  if (AUTO_CODES.has(code) && !protectedGate) {
    return { ...base, mode: "auto", plan: { kind: "markers", gate: gate.id, code } };
  }
  // Severe findings get a written diagnosis and nothing else; medium and
  // low ones without a recipe already show on the check - a row that only
  // restates them (and a text every morning about a Gemini blip) is noise.
  if (severe) return { ...base, mode: "manual", plan: { kind: "diagnosis", gate: gate.id } };
  return null;
}

function diagnose(project: string, gate: StepResult, f: Finding): string {
  const parts = [`${project} · ${gate.title} gate (${gate.status}) · ${f.severity}: ${f.text}`];
  if (f.evidence) parts.push(`Evidence: ${f.evidence.slice(0, 400)}`);
  if (f.fix) parts.push(`Suggested fix: ${f.fix}`);
  const known = KNOWN_CAUSES[f.code ?? ""];
  if (known) parts.push(known);
  return parts.join("\n");
}

const KNOWN_CAUSES: Record<string, string> = {
  "orion-dirty": "Never auto-repaired: committing or discarding the Owner's uncommitted work is their decision (queue S42). Nothing here touches the working tree.",
  "orion-ahead": "Never auto-repaired: pushing is a deploy-adjacent act. One `git push` from the live folder clears it.",
  "orion-verify-fail": "Never auto-repaired: a change in the live repo. ATLAS can stage a patch on a branch when she has a recipe; merging is the Owner's.",
  "health-unconfigured": "Acme's building has no power - a deploy or env problem on the host. Never auto-repaired (deploys).",
  "ci-fail": "The kernel's CI is red on GitHub. Never auto-repaired (the Owner's repo).",
  "site-status": "The live site is not answering 200. Never auto-repaired (deploys).",
  "site-unreachable": "The live site is unreachable from Vercel. Never auto-repaired (deploys).",
};

/**
 * a.112 - may an open row be resolved off this board? Only when its gate
 * actually RAN in the project's latest check. The nightly budget (150 s)
 * regularly degrades the slow gates to honest skips - and a skipped gate
 * says NOTHING about its findings. Without this, the first short-clock
 * night after a proposal was queued would have marked it "resolved:
 * finding no longer present" and erased the Owner's Apply button.
 */
export function findingRan(check: StoredCheck | undefined, gateId: string | null): boolean {
  if (!check || !check.gates.length) return false;
  if (gateId) {
    const g = check.gates.find((g) => g.id === gateId);
    return !!g && g.status !== "skip";
  }
  // A row from before gates were recorded on plans: resolve only off a
  // board where nothing was skipped.
  return check.gates.every((g) => g.status !== "skip");
}

/** Plan every repair for a set of stored checks, in project order. */
export function planRepairs(checks: StoredCheck[]): RepairPlan[] {
  const out: RepairPlan[] = [];
  for (const c of checks) {
    for (const g of c.gates) {
      for (const f of g.findings) {
        if (g.status === "skip") continue;
        const p = classify(c.project as ProjectName, g, f);
        if (p) out.push(p);
      }
    }
  }
  return out;
}

// ── Pure: the marker recipe ─────────────────────────────────────────────

export interface MarkerActions {
  keep: string | null;
  renames: { from: string; to: string }[];
  rewriteMd: boolean;
}

function numPrefix(name: string): number {
  const m = name.match(/^(\d+)/);
  return m ? Number(m[1]) : -1;
}

/**
 * Which folder keeps __CURRENT and which lose it. The keeper is the live
 * repo when one is marked (it stays put by rule), else the highest numeric
 * prefix. A marker is only ever stripped from a name that ENDS in it - a
 * suffix inside a name the Owner wrote (the live repo's "(live repo)") is theirs.
 */
export function markerActions(r: MarkerReport): MarkerActions {
  const renames: { from: string; to: string }[] = [];
  let keep: string | null = null;
  if (r.currents.length >= 1) {
    const live = r.currents.find((n) => IMMOVABLE.test(n));
    keep = live ?? [...r.currents].sort((a, b) => numPrefix(b) - numPrefix(a))[0];
    for (const n of r.currents) {
      if (n === keep) continue;
      if (IMMOVABLE.test(n) || !/__CURRENT$/.test(n)) continue;
      renames.push({ from: n, to: n.replace(/__CURRENT$/, "") });
    }
  }
  // No marker at all: the executor picks the newest numbered version
  // (pickCurrent) from a fresh listing - the report only lists markers.
  for (const n of r.newest) {
    if (IMMOVABLE.test(n) || !/__NEWEST$/.test(n)) continue;
    renames.push({ from: n, to: n.replace(/__NEWEST$/, "") });
  }
  // The prefix is matched as the Owner wrote it ("07", not 7) - the same rule
  // markerFindings judges by.
  const prefix = keep?.match(/^(\d+)[_-]/)?.[1] ?? null;
  const rewriteMd = !!keep && !!prefix && !new RegExp(`(^|[^0-9])${prefix}[_-]`).test(r.md ?? "");
  return { keep, renames, rewriteMd };
}

/** For marker-none: pick the version that should carry the marker, or null. */
export function pickCurrent(listing: string[]): string | null {
  const versions = listing.filter((n) => /^\d+[a-z]?_/.test(n) && !/^99_/.test(n) && !/\.(zip|gz|json|txt|md|html|js|ts)$/i.test(n));
  if (!versions.length) return null;
  return [...versions].sort((a, b) => numPrefix(b) - numPrefix(a) || b.localeCompare(a))[0];
}

/**
 * _CURRENT.md after a repair: the "**Current:**" line names the kept folder
 * (Acme writes "**Archive current:**"; both are honoured), everything
 * else is the Owner's text untouched, and one dated line at the end says ATLAS did
 * it and from what.
 */
export function rewriteCurrentMd(md: string, keep: string, previous: string[], today: string): string {
  const line = /^\*\*(Archive current|Current):\*\*\s*`[^`]*`/m;
  let out = md;
  if (line.test(md)) {
    out = md.replace(line, (_m, label: string) => `**${label}:** \`${keep}\``);
  } else {
    const h1 = md.match(/^# .*$/m);
    const ins = `**Current:** \`${keep}\`\n`;
    out = h1 ? md.replace(h1[0], `${h1[0]}\n\n${ins}`) : `${ins}\n${md}`;
  }
  const note =
    `\n\n---\n*Updated ${today} by ATLAS (marker repair): \`${keep}\` is the one folder marked __CURRENT` +
    (previous.length ? `; the marker was removed from ${previous.map((p) => `\`${p}\``).join(", ")}` : "") +
    `. Previous _CURRENT.md backed up under ~/.atlas-helper/repair-backups.*\n`;
  return out.replace(/\s+$/, "") + note;
}

// ── Pure: shell ─────────────────────────────────────────────────────────

/**
 * Quote for a PowerShell SINGLE-quoted string. Inside single quotes PowerShell
 * expands nothing, so `$`, backticks and backslashes in a Windows path are
 * literal; the only metacharacter is the quote itself, escaped by doubling.
 * (The POSIX original closed the quote, escaped, and reopened - a different
 * convention that produces broken commands if left in place.)
 */
const q = (s: string) => `'${String(s).replace(/'/g, "''")}'`;

/**
 * ROOTS ARE NOT LITERALS. CLAUDE_PROJECTS_DIR, BACKUP_DIR and WORKTREE_DIR are
 * already PowerShell DOUBLE-quoted strings ("$HOME/...") because $HOME has to
 * expand. Passing one through q() single-quotes it a second time, producing
 * '"$HOME/..."' - quotes literal, $HOME unexpanded - and PowerShell answers
 * "Illegal characters in path". Roots are interpolated raw; only leaf names
 * (a project folder, a file name) go through q().
 */

export function renameCommand(root: string, project: string, renames: { from: string; to: string }[]): string {
  // Same guard as the POSIX original: rename only when the source exists AND
  // the destination does not, so a repeat run is a no-op rather than a clobber.
  // Sentinels are unchanged - parseRenameResult still reads RENAMED /
  // RENAME_SKIPPED / RENAME_DONE.
  const d = `(Join-Path ${root} ${q(project)})`;
  const parts = renames.map((r) => {
    const from = `(Join-Path ${d} ${q(r.from)})`;
    const to = `(Join-Path ${d} ${q(r.to)})`;
    return (
      `if ((Test-Path -LiteralPath ${from}) -and -not (Test-Path -LiteralPath ${to})) { ` +
      `Move-Item -LiteralPath ${from} -Destination ${to}; ` +
      `Write-Output "RENAMED ${r.from} -> ${r.to}" } ` +
      `else { Write-Output "RENAME_SKIPPED ${r.from}" }`
    );
  });
  return parts.join("; ") + "; Write-Output RENAME_DONE";
}

export function readMdCommand(root: string, project: string): string {
  const f = `(Join-Path (Join-Path ${root} ${q(project)}) '_CURRENT.md')`;
  return (
    `if (Test-Path -LiteralPath ${f}) { Get-Content -LiteralPath ${f} -Raw -Encoding UTF8 }; ` +
    `Write-Output ''; Write-Output ATLAS_MD_END`
  );
}

/**
 * Retained for compatibility with anything still importing it. The POSIX
 * version delimited file content with this heredoc sentinel and had to defuse
 * the sentinel if it appeared in the content itself. The Windows version
 * base64-encodes the content instead, so no delimiter can collide and no
 * escaping rule can be got wrong - the class of bug the sentinel existed to
 * dodge simply does not arise.
 */
export const HEREDOC = "ATLAS_EOF_7f3a";

export function writeMdCommand(root: string, project: string, content: string, stamp: string): string {
  const dir = `(Join-Path ${root} ${q(project)})`;
  const md = `(Join-Path ${dir} '_CURRENT.md')`;
  const backupDir = `(Join-Path ${BACKUP_DIR} ${q(project)})`;
  const backup = `(Join-Path ${backupDir} '_CURRENT.md.${stamp}')`;
  // UTF-8 bytes, base64'd: arbitrary markdown crosses the wire without a
  // quoting rule anywhere, and lands byte-identical.
  const b64 = Buffer.from(content, "utf8").toString("base64");
  return (
    `New-Item -ItemType Directory -Force -Path ${backupDir} | Out-Null; ` +
    `if (Test-Path -LiteralPath ${md}) { Copy-Item -LiteralPath ${md} -Destination ${backup} -Force }; ` +
    `New-Item -ItemType Directory -Force -Path ${dir} | Out-Null; ` +
    `[IO.File]::WriteAllBytes(${md}, [Convert]::FromBase64String('${b64}')); ` +
    `Write-Output MD_WRITTEN`
  );
}

/** Undo a marker repair: the renames backwards, the md from its backup. */
export function revertCommand(root: string, project: string, renames: { from: string; to: string }[], mdStamp: string | null): string {
  const back = renames.map((r) => ({ from: r.to, to: r.from }));
  let cmd = back.length ? renameCommand(root, project, back) : "Write-Output RENAME_DONE";
  if (mdStamp) {
    const backup = `(Join-Path (Join-Path ${BACKUP_DIR} ${q(project)}) '_CURRENT.md.${mdStamp}')`;
    const md = `(Join-Path (Join-Path ${root} ${q(project)}) '_CURRENT.md')`;
    cmd +=
      `; if (Test-Path -LiteralPath ${backup}) { ` +
      `Copy-Item -LiteralPath ${backup} -Destination ${md} -Force; ` +
      `Write-Output MD_RESTORED }`;
  }
  return cmd;
}

/** The Orion fix ATLAS proposes: scripts resolve their root through fileURLToPath. */
export const ORION_FILEURL_FILES: { path: string; find: string; replace: string }[] = [
  {
    path: "scripts/check-syntax.mjs",
    find: 'import { spawnSync } from "node:child_process";\n\nconst root = new URL("../", import.meta.url);\nconst rootPath = root.pathname;',
    replace:
      'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\n\nconst root = new URL("../", import.meta.url);\n// A repo under a path with spaces ("Claude Projects") reaches readdir as\n// %20 through URL.pathname; fileURLToPath decodes it.\nconst rootPath = fileURLToPath(root);',
  },
];

/**
 * Apply a file patch in a fresh worktree off the live branch, run verify
 * there, commit on the repair branch, remove the worktree (the branch keeps
 * the commit). Sentinels carry every outcome; the tree the Owner works in is
 * never touched.
 */
export function worktreeApplyCommand(opts: { branch: string; slug: string; files: { path: string; find: string; replace: string }[]; message: string; stamp: string }): string {
  // (Join-Path X Y), never "X"/Y: PowerShell binds the trailing /Y as a second
  // positional argument and answers "Second path fragment must not be a drive
  // or UNC name". Syntactically valid, which is why the parser check missed it.
  const w = `(Join-Path ${WORKTREE_DIR} ${q(`${opts.slug}-${opts.stamp}`)})`;
  const edits = opts.files
    .map((f) => {
      // node does the replacement: exact-match, exactly once, or it refuses.
      const js =
        `const fs=require("fs");const p=process.argv[1];const s=fs.readFileSync(p,"utf8");` +
        `const a=process.env.ATLAS_FIND,b=process.env.ATLAS_REPL;const n=s.split(a).length-1;` +
        `if(n!==1){console.log("PATCH_ANCHOR "+n+" "+p);process.exit(3)}fs.writeFileSync(p,s.replace(a,b));console.log("PATCHED "+p)`;
      // $env: assignment replaces the POSIX `VAR=x cmd` prefix, which
      // PowerShell does not have. $patched carries the AND-chain that `&&`
      // used to express.
      return (
        // $LASTEXITCODE is NOT reset by a command that does not exist - it keeps
        // whatever the previous native command left, which upstream is a
        // successful `git rev-parse`. With node missing, "if ($LASTEXITCODE -ne
        // 0)" therefore read 0, $patched stayed true, and the run committed an
        // UNPATCHED tree while reporting WT_COMMIT. Reset it immediately before
        // the call so the value read afterwards can only have come from node.
        `if ($patched) { $env:ATLAS_FIND = ${q(f.find)}; $env:ATLAS_REPL = ${q(f.replace)}; ` +
        `$global:LASTEXITCODE = 0; node -e ${q(js)} ${q(f.path)}; ` +
        `if ($LASTEXITCODE -ne 0) { $patched = $false } };`
      );
    })
    .join(" ");
  return (
    `${nodePathPrelude()} $d = ${orionDirExpr()}; if (-not $d) { Write-Output WT_MISSING; return }; ` +
    `Set-Location -LiteralPath $d; ` +
    `New-Item -ItemType Directory -Force -Path ${WORKTREE_DIR} | Out-Null; ` +
    `git show-ref --verify --quiet refs/heads/${opts.branch}; ` +
    `if ($LASTEXITCODE -eq 0) { git worktree add ${w} ${opts.branch} *> $null } ` +
    `else { git worktree add -b ${opts.branch} ${w} HEAD *> $null }; ` +
    `if ($LASTEXITCODE -ne 0) { Write-Output WT_ADD_FAIL; return }; ` +
    `Write-Output "WT_BASE $(git rev-parse --short=8 HEAD)"; Set-Location -LiteralPath ${w}; ` +
    // The worktree borrows the live tree's node_modules (a symlink, ignored by
    // git and by check-syntax) so verify does not spend the clock installing.
    // A DIRECTORY JUNCTION, not a symlink: on Windows New-Item -ItemType
    // SymbolicLink needs admin or Developer Mode, while a junction needs
    // neither and behaves the same for reading node_modules.
    `if ((Test-Path -LiteralPath (Join-Path $d 'node_modules')) -and -not (Test-Path -LiteralPath 'node_modules')) { ` +
    `New-Item -ItemType Junction -Path 'node_modules' -Target (Join-Path $d 'node_modules') | Out-Null }; ` +
    // Presence check first: orionVerifyCommand does this and emits
    // VVERIFY_NO_RUNNER; this path called node and pnpm bare, so a missing
    // toolchain produced a confident false success rather than an honest skip.
    `if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Output WT_NO_NODE; ` +
    `Set-Location -LiteralPath $d; git worktree remove --force ${w} *> $null; Write-Output WT_DONE; return }; ` +
    `$patched = $true; ${edits} ` +
    `if ($patched) { ` +
    `git add -- ${opts.files.map((f) => q(f.path)).join(" ")}; ` +
    `git -c user.name=ATLAS -c user.email=atlas@local commit -q -m ${q(opts.message)}; ` +
    `Write-Output "WT_COMMIT $(git rev-parse --short=8 HEAD)"; ` +
    `$log = Join-Path $env:TEMP 'atlas-repair-verify.log'; ` +
    `if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) { Write-Output WT_NO_RUNNER } else { ` +
    `$global:LASTEXITCODE = 0; pnpm run verify *> $log; ` +
    `$t = ''; if (Test-Path -LiteralPath $log) { $t = Get-Content -LiteralPath $log -Raw -Encoding UTF8 }; ` +
    `if ($LASTEXITCODE -eq 0) { Write-Output WT_VERIFY_OK; Write-Output $t.Substring([Math]::Max(0, $t.Length - 300)) } ` +
    `else { Write-Output WT_VERIFY_FAIL; Write-Output $t.Substring([Math]::Max(0, $t.Length - 1200)) } } } ` +
    `else { Write-Output WT_PATCH_FAIL }; ` +
    `Set-Location -LiteralPath $d; git worktree remove --force ${w} *> $null; Write-Output WT_DONE`
  );
}

export interface WorktreeResult {
  ok: boolean;
  base?: string;
  commit?: string;
  verify: "ok" | "fail" | "unknown";
  error?: string;
  tail: string;
}

export function parseWorktreeResult(text: string): WorktreeResult {
  if (/WT_MISSING/.test(text)) return { ok: false, verify: "unknown", error: "orion-live not found", tail: "" };
  if (/WT_ADD_FAIL/.test(text)) return { ok: false, verify: "unknown", error: "git worktree add failed (branch or path already in use?)", tail: text.slice(0, 300) };
  // An honest skip, not a success. Before these sentinels existed a missing
  // toolchain produced a commit of an unpatched tree plus WT_VERIFY_OK,
  // because $LASTEXITCODE still held the 0 from an earlier git call.
  if (/WT_NO_NODE/.test(text)) return { ok: false, verify: "unknown", error: "node is not on the PC's PATH, so the patch was never applied", tail: "" };
  const base = text.match(/WT_BASE (\S+)/)?.[1];
  const commit = text.match(/WT_COMMIT (\S+)/)?.[1];
  if (/PATCH_ANCHOR/.test(text)) return { ok: false, base, verify: "unknown", error: `patch anchor did not match exactly once: ${text.match(/PATCH_ANCHOR [^\n]*/)?.[0]}`, tail: "" };
  if (/WT_PATCH_FAIL/.test(text)) return { ok: false, base, verify: "unknown", error: "patch did not apply", tail: text.slice(0, 300) };
  if (!commit) return { ok: false, base, verify: "unknown", error: "no commit sentinel", tail: text.slice(0, 300) };
  // WT_NO_RUNNER means pnpm was absent: the commit happened, the verification
  // did not. "unknown" is the honest value; "ok" would be a lie.
  const verify = /WT_NO_RUNNER/.test(text)
    ? "unknown"
    : /WT_VERIFY_OK/.test(text)
      ? "ok"
      : /WT_VERIFY_FAIL/.test(text)
        ? "fail"
        : "unknown";
  const tail = (text.split(/WT_VERIFY_(?:OK|FAIL)/)[1] ?? "").replace(/WT_DONE\s*$/, "").trim().slice(0, 800);
  return { ok: true, base, commit, verify, tail };
}

// ── Schema ──────────────────────────────────────────────────────────────

let schemaReady: Promise<boolean> | null = null;

export function ensureRepairSchema(): Promise<boolean> {
  if (!schemaReady) {
    schemaReady = (async () => {
      try {
        await db.execute(sql`CREATE TABLE IF NOT EXISTS project_repairs (
          id serial PRIMARY KEY,
          project text NOT NULL,
          code text NOT NULL,
          mode text NOT NULL,
          status text NOT NULL DEFAULT 'planned',
          severity text NOT NULL DEFAULT 'low',
          title text NOT NULL,
          diagnosis text NOT NULL DEFAULT '',
          fingerprint text NOT NULL,
          plan jsonb NOT NULL DEFAULT '{}',
          result jsonb NOT NULL DEFAULT '{}',
          root text NOT NULL DEFAULT '',
          next text,
          created_at timestamptz NOT NULL DEFAULT now(),
          applied_at timestamptz
        )`);
        await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS project_repairs_open ON project_repairs (fingerprint, root) WHERE status IN ('planned','queued')`);
        return true;
      } catch (err) {
        console.error("projrepair: schema bootstrap failed", err);
        schemaReady = null;
        return false;
      }
    })();
  }
  return schemaReady;
}

export interface RepairRow {
  id: number;
  project: string;
  code: string;
  mode: RepairMode;
  status: RepairStatus;
  severity: string;
  title: string;
  diagnosis: string;
  plan: Record<string, unknown>;
  result: Record<string, unknown>;
  root: string;
  next: string | null;
  createdAt: string;
  appliedAt: string | null;
}

function rowOf(r: Record<string, unknown>): RepairRow {
  return {
    id: r.id as number,
    project: r.project as string,
    code: r.code as string,
    mode: r.mode as RepairMode,
    status: r.status as RepairStatus,
    severity: r.severity as string,
    title: r.title as string,
    diagnosis: (r.diagnosis as string) ?? "",
    plan: (r.plan as Record<string, unknown>) ?? {},
    result: (r.result as Record<string, unknown>) ?? {},
    root: (r.root as string) ?? "",
    next: (r.next as string | null) ?? null,
    createdAt: r.created_at as string,
    appliedAt: (r.applied_at as string | null) ?? null,
  };
}

export async function listRepairs(limit = 40): Promise<RepairRow[]> {
  if (!(await ensureRepairSchema())) return [];
  const rows = (await db.execute(sql`
    SELECT id, project, code, mode, status, severity, title, diagnosis, plan, result, root, next,
           created_at::text AS created_at, applied_at::text AS applied_at
    FROM project_repairs ORDER BY created_at DESC LIMIT ${limit}
  `)) as unknown as Record<string, unknown>[];
  return rows.map(rowOf);
}

async function getRepair(id: number): Promise<RepairRow | null> {
  const rows = (await db.execute(sql`
    SELECT id, project, code, mode, status, severity, title, diagnosis, plan, result, root, next,
           created_at::text AS created_at, applied_at::text AS applied_at
    FROM project_repairs WHERE id = ${id}
  `)) as unknown as Record<string, unknown>[];
  return rows[0] ? rowOf(rows[0]) : null;
}

async function setRepair(id: number, status: RepairStatus, result: Record<string, unknown>, applied = false): Promise<void> {
  await db.execute(sql`
    UPDATE project_repairs SET status = ${status}, result = ${JSON.stringify(result)},
      applied_at = CASE WHEN ${applied} THEN now() ELSE applied_at END
    WHERE id = ${id}
  `);
}

// ── Ledger ──────────────────────────────────────────────────────────────

async function logToLedger(project: string, statement: string, quote: string): Promise<void> {
  try {
    if (!(await ensureLedgerSchema())) return;
    const src = (await db.execute(sql`
      INSERT INTO ledger_sources (origin, project, path, title, indexed_at)
      VALUES ('doc', 'Atlas', 'projects:repairs', 'Project repairs (ATLAS)', now())
      ON CONFLICT (path) DO UPDATE SET updated_at = now(), indexed_at = now()
      RETURNING id
    `)) as unknown as { id: number }[];
    const sourceId = src[0]?.id;
    if (!sourceId) return;
    const today = new Date().toISOString().slice(0, 10);
    const proj = project === "ATLAS" ? "Atlas" : project;
    await db.execute(sql`
      INSERT INTO ledger_entries (source_id, project, kind, date, statement, quote, link, hash)
      VALUES (${sourceId}, ${proj}, 'decision', ${today}, ${statement}, ${quote.slice(0, 200)}, '/projects',
              ${entryHash(proj, statement)})
      ON CONFLICT (hash) DO NOTHING
    `);
    await db.execute(sql`UPDATE ledger_sources SET entries = entries + 1 WHERE id = ${sourceId}`);
  } catch (err) {
    console.error("projrepair: ledger log failed", err);
  }
}

// ── The marker repair (edge) ────────────────────────────────────────────

function stamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

function folderName(project: ProjectName): string {
  return project === "ATLAS" ? "Atlas" : project;
}

async function repairMarkers(project: ProjectName, root: string): Promise<{ ok: boolean; result: Record<string, unknown> }> {
  const folder = folderName(project);
  const before = await readMarkers(root);
  const rep = before.reports.find((r) => r.project === folder);
  if (!before.ok || !rep) return { ok: false, result: { error: before.error ?? "no report for the folder" } };
  if (rep.missing) return { ok: false, result: { error: "folder missing" } };

  const actions = markerActions(rep);
  const result: Record<string, unknown> = { before: { currents: rep.currents, newest: rep.newest }, renames: actions.renames, keep: actions.keep };

  // marker-none: pick a version to mark.
  if (!actions.keep) {
    const listing = unwrapPc(await runOnPc("shell", {
      command: `Get-ChildItem -LiteralPath (Join-Path ${root} ${q(folder)}) -Force | ForEach-Object { $_.Name }`,
    }, PC_STEP_TIMEOUT_MS));
    const pick = pickCurrent(listing.text.split("\n").map((l) => l.trim()).filter(Boolean));
    if (!pick) return { ok: false, result: { ...result, error: "no numbered version to mark" } };
    actions.keep = `${pick}__CURRENT`;
    actions.renames.push({ from: pick, to: actions.keep });
    actions.rewriteMd = true;
    result.keep = actions.keep;
    result.renames = actions.renames;
  }

  if (actions.renames.length) {
    const r = unwrapPc(await runOnPc("shell", { command: renameCommand(root, folder, actions.renames) }, PC_STEP_TIMEOUT_MS));
    result.renameOutput = r.text.slice(0, 400);
    if (!/RENAME_DONE/.test(r.text)) return { ok: false, result: { ...result, error: r.error ?? "rename did not finish" } };
    // a.110, from the first rehearsal: a rename is refused when the stripped
    // name already exists beside the marked one (never overwrite). Say so.
    if (/RENAME_SKIPPED/.test(r.text))
      return { ok: false, result: { ...result, error: "rename refused: the un-marked name already exists (or the source vanished) - two entries differ only by the marker; nothing was overwritten" } };
  }

  if (actions.rewriteMd && actions.keep) {
    const md = unwrapPc(await runOnPc("shell", { command: readMdCommand(root, folder) }, PC_STEP_TIMEOUT_MS));
    const old = md.text.split("ATLAS_MD_END")[0] ?? "";
    const st = stamp();
    const today = new Date().toISOString().slice(0, 10);
    const previous = actions.renames.filter((r) => r.to !== actions.keep).map((r) => r.from);
    const next = rewriteCurrentMd(old.replace(/\n$/, ""), actions.keep, previous, today);
    const w = unwrapPc(await runOnPc("shell", { command: writeMdCommand(root, folder, next, st) }, PC_STEP_TIMEOUT_MS));
    result.mdStamp = st;
    result.mdWritten = /MD_WRITTEN/.test(w.text);
    if (!result.mdWritten) return { ok: false, result: { ...result, error: w.error ?? "md write failed" } };
  }

  // Verify: re-read the gate; the repaired folder must come back clean.
  const after = await readMarkers(root);
  const rep2 = after.reports.find((r) => r.project === folder);
  const remaining = rep2 ? markerFindings(rep2) : [{ severity: "low", text: "re-read failed" } as Finding];
  result.after = rep2 ? { currents: rep2.currents, newest: rep2.newest } : null;
  result.remainingFindings = remaining.map((f) => f.text);
  return { ok: remaining.length === 0, result };
}

// ── Runs ────────────────────────────────────────────────────────────────

export interface RepairRunResult {
  planned: number;
  applied: number;
  failed: number;
  queued: number;
  diagnosed: number;
  skipped: string[];
  rows: { id: number; project: string; code: string; mode: RepairMode; status: RepairStatus }[];
  ms: number;
}

/**
 * Plan and execute repairs for the latest stored checks (or a given set).
 * Auto repairs run now and are verified; proposed patches and diagnoses
 * are queued once (a fingerprint that already has an open row is not
 * re-queued nightly); the Owner is texted once per run when anything new waits
 * on them.
 */
export async function runRepairs(opts: { checks?: StoredCheck[]; root?: string; deadlineMs?: number; apply?: boolean } = {}): Promise<RepairRunResult> {
  const t0 = Date.now();
  const deadline = t0 + (opts.deadlineMs ?? REPAIR_BUDGET_MS);
  const root = opts.root ?? CLAUDE_PROJECTS_DIR;
  // Whether an "auto" marker fix is actually applied to the PC, or only queued
  // for the Owner. runRepairs is only ever called from the crons (pulse, beat
  // catch-up), so this is an autonomous context: default to autopilot OFF, so
  // ATLAS proposes the fix and the Owner applies it, rather than renaming their
  // folders and committing on their machine unprompted. Explicit opts.apply
  // (e.g. from an Owner-driven request) overrides. See autopilotOn().
  const doApply = opts.apply ?? (process.env.ATLAS_AUTOPILOT === "on");
  const out: RepairRunResult = { planned: 0, applied: 0, failed: 0, queued: 0, diagnosed: 0, skipped: [], rows: [], ms: 0 };
  if (!(await ensureRepairSchema())) return { ...out, skipped: ["schema"], ms: Date.now() - t0 };
  const checks = opts.checks ?? (await latestChecks());
  const plans = planRepairs(checks);
  out.planned = plans.length;
  const newlyQueued: RepairPlan[] = [];
  const alive = await pcAlive();

  // An open row whose finding is gone from the latest board resolved
  // itself (the Owner fixed it, or the weather changed): close it, so the strip
  // shows what is true now. a.112: "gone" requires the row's gate to have
  // RUN on that board - a skipped gate proves nothing (findingRan).
  const live = new Set(plans.map((p) => p.fingerprint));
  const byProject = new Map(checks.map((c) => [c.project, c]));
  const open = (await db.execute(sql`
    SELECT id, fingerprint, project, plan FROM project_repairs WHERE status IN ('planned','queued') AND root = ${root === CLAUDE_PROJECTS_DIR ? "" : root}
  `)) as unknown as { id: number; fingerprint: string; project: string; plan: Record<string, unknown> }[];
  for (const o of open) {
    if (live.has(o.fingerprint)) continue;
    const gateId = typeof o.plan?.gate === "string" ? o.plan.gate : null;
    if (!findingRan(byProject.get(o.project), gateId)) continue;
    await setRepair(o.id, "resolved", { resolved: "finding no longer present" });
  }

  for (const p of plans) {
    // One open row per fingerprint; a repeat of a known finding is not a new row.
    const inserted = (await db.execute(sql`
      INSERT INTO project_repairs (project, code, mode, status, severity, title, diagnosis, fingerprint, plan, root, next)
      VALUES (${p.project}, ${p.code}, ${p.mode}, ${p.mode === "auto" && doApply ? "planned" : "queued"}, ${p.severity}, ${p.title},
              ${p.diagnosis}, ${p.fingerprint}, ${JSON.stringify(p.plan)}, ${root === CLAUDE_PROJECTS_DIR ? "" : root}, ${p.next ?? null})
      ON CONFLICT (fingerprint, root) WHERE status IN ('planned','queued') DO NOTHING
      RETURNING id
    `)) as unknown as { id: number }[];
    const id = inserted[0]?.id;
    if (!id) {
      out.skipped.push(`${p.project}:${p.code} already open`);
      continue;
    }
    if (p.mode === "auto" && !doApply) {
      // Autopilot is off: an auto-fixable marker issue is HELD, not applied.
      // It goes on the same queue the Owner reviews on /projects, so they see
      // exactly what ATLAS would fix and applies it themselves.
      out.queued++;
      out.rows.push({ id, project: p.project, code: p.code, mode: p.mode, status: "queued" });
      newlyQueued.push(p);
      await logToLedger(
        p.project,
        `ATLAS found a version-marker issue in ${p.project} (${p.code}) it can fix automatically, and HELD it for your approval (autopilot off): ${p.title}. Apply it on /projects; nothing changed.`,
        p.title
      );
      continue;
    }
    if (p.mode === "auto") {
      if (!alive) {
        await setRepair(id, "failed", { error: "PC helper not connected" });
        out.failed++;
        out.rows.push({ id, project: p.project, code: p.code, mode: p.mode, status: "failed" });
        continue;
      }
      if (Date.now() > deadline - 20_000) {
        await setRepair(id, "failed", { error: "out of time this pass" });
        out.failed++;
        out.rows.push({ id, project: p.project, code: p.code, mode: p.mode, status: "failed" });
        continue;
      }
      const r = await repairMarkers(p.project, root);
      await setRepair(id, r.ok ? "applied" : "failed", r.result, r.ok);
      out.rows.push({ id, project: p.project, code: p.code, mode: p.mode, status: r.ok ? "applied" : "failed" });
      if (r.ok) {
        out.applied++;
        const renames = (r.result.renames as { from: string; to: string }[]) ?? [];
        await logToLedger(
          p.project,
          `ATLAS repaired ${p.project}'s version markers${root !== CLAUDE_PROJECTS_DIR ? " (scratch copy)" : ""}: ` +
            `${r.result.keep} is the one __CURRENT` +
            (renames.length ? `; renamed ${renames.map((x) => `${x.from} → ${x.to}`).join(", ")}` : "") +
            `; _CURRENT.md ${r.result.mdWritten ? "rewritten (backup kept)" : "unchanged"}. Reversible from /projects.`,
          p.title
        );
      } else out.failed++;
    } else {
      if (p.mode === "proposed") out.queued++;
      else out.diagnosed++;
      out.rows.push({ id, project: p.project, code: p.code, mode: p.mode, status: "queued" });
      newlyQueued.push(p);
      await logToLedger(
        p.project,
        p.mode === "proposed"
          ? `ATLAS queued a proposed patch for ${p.project} (${p.code}): ${p.title}. Waiting on the Owner's Apply on /projects; nothing changed.`
          : `ATLAS diagnosed a ${p.severity} finding in ${p.project} (${p.code}) and did not touch it: ${p.title}`,
        p.title
      );
    }
  }

  if (newlyQueued.length || out.applied || out.failed) {
    const bits: string[] = [];
    if (out.applied) bits.push(`fixed ${out.applied} marker issue${out.applied === 1 ? "" : "s"} (reversible on /projects)`);
    if (out.failed) bits.push(`${out.failed} repair${out.failed === 1 ? "" : "s"} failed`);
    const proposed = newlyQueued.filter((p) => p.mode === "proposed");
    if (proposed.length) bits.push(`${proposed.length} patch${proposed.length === 1 ? "" : "es"} waiting on your Apply: ${proposed.map((p) => p.title).join("; ").slice(0, 200)}`);
    const manual = newlyQueued.filter((p) => p.mode === "manual");
    if (manual.length) bits.push(`${manual.length} diagnosed, not touched`);
    try {
      await textOwner(`Projects: ${bits.join(" · ")}.`, "projects");
    } catch (err) {
      console.error("projrepair: text failed", err);
    }
  }
  out.ms = Date.now() - t0;
  return out;
}

/** the Owner's click: run the proposed recipe. Never merges. */
export async function applyRepair(id: number): Promise<{ ok: boolean; status: RepairStatus; result: Record<string, unknown> }> {
  const row = await getRepair(id);
  if (!row) return { ok: false, status: "failed", result: { error: "no such repair" } };
  if (row.status !== "queued" || row.mode !== "proposed") return { ok: false, status: row.status, result: { error: `not applicable: ${row.mode}/${row.status}` } };
  if (!(await pcAlive())) return { ok: false, status: row.status, result: { error: "PC helper not connected" } };
  const kind = row.plan.kind;
  if (kind !== "orion-worktree") return { ok: false, status: row.status, result: { error: `no executor for ${kind}` } };
  const branch = String(row.plan.branch ?? "atlas/repair");
  const files = row.plan.files as { path: string; find: string; replace: string }[];
  const cmd = worktreeApplyCommand({ branch, slug: branch.replace(/^atlas\//, "").replace(/[^a-z0-9-]/gi, "-"), files, message: `ATLAS repair: ${row.title}`, stamp: stamp() });
  const raw = unwrapPc(await runOnPc("shell", { command: cmd }, ORION_VERIFY_MAX_MS + 30_000));
  const r = parseWorktreeResult(raw.text);
  const result: Record<string, unknown> = { branch, base: r.base, commit: r.commit, verify: r.verify, tail: r.tail, error: r.error };
  const status: RepairStatus = r.ok ? "applied_by_owner" : "failed";
  await setRepair(id, status, result, r.ok);
  if (r.ok) {
    await logToLedger(
      row.project,
      `the Owner applied ATLAS's patch "${row.title}" in ${row.project}: commit ${r.commit} on branch ${branch} (base ${r.base}); verify ${r.verify}. Not merged - merging is the Owner's.`,
      row.title
    );
  }
  return { ok: r.ok, status, result };
}

export async function declineRepair(id: number): Promise<boolean> {
  const row = await getRepair(id);
  if (!row || row.status !== "queued") return false;
  await setRepair(id, "declined", { ...row.result, declined: true });
  await logToLedger(row.project, `the Owner declined ATLAS's proposed repair for ${row.project} (${row.code}): ${row.title}.`, row.title);
  return true;
}

/** Undo an auto marker repair from its own record. */
export async function revertRepair(id: number): Promise<{ ok: boolean; result: Record<string, unknown> }> {
  const row = await getRepair(id);
  if (!row) return { ok: false, result: { error: "no such repair" } };
  if (row.status !== "applied" || row.plan.kind !== "markers") return { ok: false, result: { error: `not revertible: ${row.mode}/${row.status}` } };
  if (!(await pcAlive())) return { ok: false, result: { error: "PC helper not connected" } };
  const root = row.root || CLAUDE_PROJECTS_DIR;
  const renames = (row.result.renames as { from: string; to: string }[]) ?? [];
  const r = unwrapPc(await runOnPc("shell", { command: revertCommand(root, folderName(row.project as ProjectName), renames, (row.result.mdStamp as string) ?? null) }, PC_STEP_TIMEOUT_MS));
  const ok = /RENAME_DONE/.test(r.text);
  await setRepair(id, ok ? "reverted" : row.status, { ...row.result, revertOutput: r.text.slice(0, 400) });
  if (ok) await logToLedger(row.project, `the Owner reverted ATLAS's marker repair #${id} in ${row.project}; the folder is back to its previous names.`, row.title);
  return { ok, result: { output: r.text.slice(0, 400) } };
}

/**
 * The 5B acceptance, runnable any time: build a scratch copy of the three
 * folder NAMES (no contents) under ~/.atlas-helper/scratch, plant a second
 * __CURRENT in one of them, run the marker gate on that root, then the
 * repair, and return both boards. The real folders are never involved.
 */
export async function rehearseRepair(): Promise<Record<string, unknown>> {
  if (!(await pcAlive())) return { error: "PC helper not connected" };
  const st = stamp();
  const root = `"$HOME/.atlas-helper/scratch/${st}"`;
  const plant =
    `New-Item -ItemType Directory -Force -Path ${root} | Out-Null; ` +
    `foreach ($p in @('Acme','Atlas','Orion')) { ` +
    `$dst = Join-Path ${root} $p; New-Item -ItemType Directory -Force -Path $dst | Out-Null; ` +
    `$src = Join-Path ${CLAUDE_PROJECTS_DIR} $p; ` +
    `if (Test-Path -LiteralPath $src) { Get-ChildItem -LiteralPath $src -Force | ForEach-Object { ` +
    `if ($_.Name -eq '_CURRENT.md') { Copy-Item -LiteralPath $_.FullName -Destination $dst -Force } ` +
    `else { New-Item -ItemType Directory -Force -Path (Join-Path $dst $_.Name) | Out-Null } } } }; ` +
    // The plant: a second folder in Atlas marked __CURRENT, numbered lower,
    // whose un-marked name does not already exist (a.110 - the first
    // rehearsal planted 05_…zip__CURRENT beside the real 05_…zip and the
    // repair rightly refused to overwrite).
    `New-Item -ItemType Directory -Force -Path (Join-Path (Join-Path ${root} 'Atlas') '06_v0.9.0-a72_2026-08-21__atlas-neon-db-backup__CURRENT') | Out-Null; ` +
    `Write-Output PLANTED; Get-ChildItem -LiteralPath (Join-Path ${root} 'Atlas') -Force | ForEach-Object { $_.Name }`;
  const planted = unwrapPc(await runOnPc("shell", { command: plant }, PC_STEP_TIMEOUT_MS));
  if (!/PLANTED/.test(planted.text)) return { error: "plant failed", output: planted.text.slice(0, 300) };
  const before = await readMarkers(root);
  const gates = (rep: MarkerReport): StepResult => ({ id: "markers", title: "Version markers", status: markerFindings(rep).length ? "warn" : "pass", findings: markerFindings(rep), metrics: {}, repaired: [], ms: 0 });
  const checks: StoredCheck[] = before.reports.map((rep) => ({
    id: 0,
    project: rep.project === "Atlas" ? "ATLAS" : rep.project,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    status: "amber",
    gates: [gates(rep)],
  }));
  const run = await runRepairs({ checks, root });
  const after = await readMarkers(root);
  return {
    root,
    planted: planted.text.split("PLANTED")[1]?.trim().slice(0, 400),
    before: before.reports.map((r) => ({ project: r.project, currents: r.currents, findings: markerFindings(r).map((f) => f.text) })),
    run,
    after: after.reports.map((r) => ({ project: r.project, currents: r.currents, findings: markerFindings(r).map((f) => f.text) })),
  };
}

// ── The nightly catch-up (a.112) ────────────────────────────────────────

/** The beat's after() gets ~this much once the response has gone out. */
export const CATCHUP_BUDGET_MS = 270_000;

export interface CatchupResult {
  skipped?: string;
  checks?: { project: string; status: string; findings: number; ms: number }[];
  checksMs?: number;
  repairs?: Record<string, unknown>;
  ms?: number;
}

/**
 * The first live morning proved the design flaw: the pulse's four Opus
 * prompts ate its whole 300 s and step 7 was killed unrun - the board
 * stayed on yesterday and `due` sat true all day. The external pinger
 * already hits /api/beat every five minutes; this gives the nightly pass
 * that cadence as a fallback. Due-gated, window-gated (the pulse's slot
 * gets five minutes' grace), PC-gated until afternoon (the board's value
 * is mostly PC-side; a later beat retries), and claim-gated so exactly
 * one caller a day runs it. Anonymous callers can therefore trigger at
 * most one read-only check pass per day - the same pass the pulse runs.
 */
export async function nightlyCatchup(budgetMs = CATCHUP_BUDGET_MS): Promise<CatchupResult> {
  const t0 = Date.now();
  const now = new Date();
  if (!catchupWindowOpen(now)) return { skipped: "before the window" };
  if (!(await projCheckDue())) return { skipped: "not due" };
  if (catchupNeedsPc(now) && !(await pcAlive())) return { skipped: "PC asleep - a later beat retries" };
  if (!(await claimNightly(centralDateStr(now), "beat"))) return { skipped: "already claimed today" };
  const r = await runProjectChecks({ deadlineMs: Math.max(60_000, budgetMs - 70_000) });
  const out: CatchupResult = {
    checks: r.ran.map((p) => ({ project: p.project, status: p.status, findings: p.findings, ms: p.ms })),
    checksMs: r.ms,
  };
  const left = budgetMs - (Date.now() - t0);
  if (left > 45_000) {
    try {
      const rep = await runRepairs({ deadlineMs: left - 15_000 });
      out.repairs = { applied: rep.applied, failed: rep.failed, queued: rep.queued, diagnosed: rep.diagnosed, ms: rep.ms };
    } catch (err) {
      console.error("catchup: repairs failed", err);
      out.repairs = { skipped: "crashed" };
    }
  } else out.repairs = { skipped: "no time left" };
  out.ms = Date.now() - t0;
  return out;
}
