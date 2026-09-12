import { db } from "@/db";
import { sql } from "drizzle-orm";
import { mintSessionToken, sessionSecret } from "./auth";
import { centralDateStr } from "./dates";
import { runOnPc, helperConfigured, helperLastSeen } from "./helper";
import { unwrapPc, PROJECT_ROOT } from "./ledger";
import { SITES } from "./sites";
import { STEPS, worst, type Ctx, type Finding, type StepResult } from "./checkup/shared";
import {
  stepVersion,
  stepRepo,
  stepRoutes,
  stepAuth,
  stepRedTeam,
  stepHeaders,
  stepSecrets,
} from "./checkup/gates-edge";
import { stepDb, stepMemory, stepProviders, stepVoice, stepGoogle } from "./checkup/gates-core";
import { stepSoak, stepDeploys, stepCrons } from "./checkup/gates-ops";

/**
 * a.106 - Projects, part A: headless checks (build queue item 5A).
 *
 * the Owner never babysits Acme, Orion, or ATLAS: a nightly pass (due-gated in
 * the daily /api/pulse, the a.95 way) plus an on-demand button runs each
 * project's check HEADLESSLY and stores the result with severity and
 * evidence. Part A only reports; the repair policy is part B.
 *
 * What "each project's /check" honestly means from a Vercel function
 * (ATLAS-MAP §5):
 *  - ATLAS:    the real 15-gate /api/checkup board, run in-process against
 *            the production origin with a short-lived session token this
 *            server mints for itself (the gates authenticate with a cookie;
 *            headless has no browser to borrow one from). fix stays false.
 *  - Orion: the live folder on the PC is a real repo with plain-Node
 *            check scripts - `pnpm run verify` through the helper, plus
 *            git cleanliness (a dirty or unpushed live repo is exactly the
 *            "deploy hash may not match the tree" condition the queue
 *            names). The site itself must answer.
 *  - Acme: no local kernel exists (ATLAS-MAP §5), so the check is the live
 *            door and the building's power: / answers, /api/health answers
 *            WITH `configured: true`, and - when ACME_REPO is set - the
 *            kernel's latest CI run on GitHub. Acme isolation (queue
 *            rule 4): nothing here reads anything under a case, ever.
 *  - All:    version-marker sanity across ~/Documents/Claude Projects -
 *            exactly one __CURRENT per project, no legacy __NEWEST, and
 *            _CURRENT.md naming the same version ("two folders marked
 *            current is worse than none").
 *
 * Everything that decides something is pure and exported for tests: the
 * marker-report parser, the orion repo parser, the sentinel rules, the
 * roll-up and the due rule. The PC, GitHub and the network are edges.
 */

export type ProjectStatus = "green" | "amber" | "red";

export const PROJECTS = ["Acme", "Orion", "ATLAS"] as const;
export type ProjectName = (typeof PROJECTS)[number];

/** The nightly pass must fit inside whatever is left of the pulse's clock. */
export const NIGHTLY_BUDGET_MS = 150_000;
export const ON_DEMAND_BUDGET_MS = 240_000;
/** The Orion verify run is the slowest single step; never let it eat the budget. */
export const ORION_VERIFY_MAX_MS = 120_000;
export const PC_STEP_TIMEOUT_MS = 25_000;
/** The headless ATLAS board authenticates with a token that dies quickly. */
export const HEADLESS_COOKIE_TTL_MS = 15 * 60 * 1000;

// ── Pure: shell commands (sentinels, because unwrapPc keeps stdout even
// on a non-zero exit - the exit code must travel IN the text) ────────────

// PowerShell expands $HOME inside double quotes and accepts forward slashes,
// so the shape of this constant survives the port unchanged. The location
// itself comes from ledger.PROJECT_ROOT so there is ONE place to change it
// (ATLAS_PROJECTS_DIR), rather than the same literal in several files.
export const CLAUDE_PROJECTS_DIR = `"$HOME/${PROJECT_ROOT}"`;

/** One command reports the marker state of every project folder. */
export function markerCommand(root: string = CLAUDE_PROJECTS_DIR): string {
  // PowerShell port of the POSIX original. parseMarkerReport is unchanged and
  // still splits on "== ", so the OUTPUT CONTRACT is identical: a "== Name"
  // header (or "== Name MISSING"), the bare folder listing, "-- MD", the first
  // 600 characters of _CURRENT.md, then "-- END".
  return (
    `foreach ($p in @('Acme','Atlas','Orion')) { ` +
    `$d = Join-Path ${root} $p; ` +
    `if (-not (Test-Path -LiteralPath $d)) { Write-Output "== $p MISSING"; continue }; ` +
    `Write-Output "== $p"; ` +
    `Get-ChildItem -LiteralPath $d -Force | ForEach-Object { $_.Name }; ` +
    `Write-Output '-- MD'; ` +
    `$md = Join-Path $d '_CURRENT.md'; ` +
    `if (Test-Path -LiteralPath $md) { $t = Get-Content -LiteralPath $md -Raw -Encoding UTF8; ` +
    `Write-Output $t.Substring(0, [Math]::Min(600, $t.Length)) }; ` +
    `Write-Output ''; Write-Output '-- END' }`
  );
}

/** Locate the orion-live repo without hard-coding its numbered name. */
/**
 * The expression that locates the orion-live repo without hard-coding its
 * numbered folder name. Emits a PowerShell command whose output is the path,
 * so callers assign it with $d = (...) exactly as they did with $( ) before.
 */
export function orionDirExpr(): string {
  return (
    `(Get-ChildItem -LiteralPath (Join-Path ${CLAUDE_PROJECTS_DIR} 'Orion') -Directory ` +
    `-Filter '*orion-live*' -ErrorAction SilentlyContinue | ` +
    `Select-Object -First 1 -ExpandProperty FullName)`
  );
}

export function orionRepoCommand(): string {
  // Same sentinels, same order, PowerShell plumbing. `git` itself is
  // cross-platform, so only the shell around it changes. 2>$null replaces
  // 2>/dev/null, and Measure-Object replaces `wc -l`.
  return (
    `$d = ${orionDirExpr()}; if (-not $d) { Write-Output 'VREPO_MISSING' } else { ` +
    `Set-Location -LiteralPath $d; ` +
    `$h = (git rev-parse --short=8 HEAD 2>$null); if (-not $h) { $h = 'none' }; ` +
    `Write-Output "VREPO_HEAD $h"; ` +
    `Write-Output "VREPO_BRANCH $(git rev-parse --abbrev-ref HEAD 2>$null)"; ` +
    `$st = @(git status --porcelain 2>$null); ` +
    `Write-Output "VREPO_DIRTY $($st.Count)"; ` +
    `$st | Select-Object -First 5; ` +
    `$a = (git rev-list --count '@{u}..HEAD' 2>$null); if (-not $a) { $a = 'unknown' }; ` +
    `Write-Output "VREPO_AHEAD $a" }`
  );
}

/**
 * The PATH the helper's non-login shell needs before any node/pnpm command
 * (a.107/a.108, see orionVerifyCommand). Exported so the repair policy
 * (a.109) runs a project's tests under exactly the same toolchain.
 */
export function nodePathPrelude(): string {
  // Windows port. The original hunted for node in Homebrew and ~/.local because
  // the helper's non-login shell had no PATH; the same problem exists here for a
  // different reason - a service-launched PowerShell does not see a per-user PATH
  // set after it started - so the same fix applies with Windows locations.
  //
  // The /tmp shell shim becomes a .cmd shim, because that is what Windows will
  // execute when a child process looks up "pnpm" on PATH. Same trick, same
  // reason: pnpm must exist for the WHOLE process tree, not just this shell.
  return (
    `$cands = @("$env:ProgramFiles\\nodejs", "$env:LOCALAPPDATA\\Programs\\nodejs", ` +
    `"$env:APPDATA\\npm", "$env:LOCALAPPDATA\\pnpm"); ` +
    `foreach ($b in $cands) { if (Test-Path -LiteralPath $b) { $env:Path = "$b;$env:Path" } }; ` +
    `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'; ` +
    `if (-not (Get-Command pnpm -ErrorAction SilentlyContinue) -and (Get-Command corepack -ErrorAction SilentlyContinue)) { ` +
    `$shim = Join-Path $env:TEMP 'atlas-pnpm-shim'; ` +
    `New-Item -ItemType Directory -Force -Path $shim | Out-Null; ` +
    `Set-Content -LiteralPath (Join-Path $shim 'pnpm.cmd') -Value '@corepack pnpm %*' -Encoding ASCII; ` +
    `$env:Path = "$shim;$env:Path" }; `
  );
}

export function orionVerifyCommand(): string {
  // s55: the helper shell has no node on PATH. a.107, from the first live
  // run: pnpm exists NOWHERE on this PC and node lives at
  // ~/.local/node-v24.19.0-darwin-x64/bin - a login-shell PATH the helper
  // never sources. a.108, from the second: Orion's verify script CALLS
  // pnpm internally ("pnpm run check && pnpm test"), so an npm fallback
  // dies one level down - and corepack's own `corepack pnpm run` dies the
  // same way, because the child shell pnpm spawns has no pnpm either. The
  // honest fix is a real `pnpm` on PATH for the whole process tree: a
  // one-line /tmp shim that execs `corepack pnpm` (corepack ships with the
  // node install), created only when corepack exists and pnpm does not.
  // The node bin dir is globbed so a node upgrade keeps working.
  return (
    `${nodePathPrelude()} ` +
    `$d = ${orionDirExpr()}; ` +
    `if (-not $d) { Write-Output 'VVERIFY_MISSING' } else { ` +
    `$runner = ''; ` +
    `if (Get-Command pnpm -ErrorAction SilentlyContinue) { $runner = 'pnpm' } ` +
    `elseif (Get-Command npm -ErrorAction SilentlyContinue) { $runner = 'npm' }; ` +
    `if (-not $runner) { Write-Output 'VVERIFY_NO_RUNNER' } else { ` +
    `Set-Location -LiteralPath $d; Write-Output "VVERIFY_RUNNER $runner"; ` +
    `$log = Join-Path $env:TEMP 'atlas-projcheck-verify.log'; ` +
    `& $runner run verify *> $log; ` +
    `$t = ''; if (Test-Path -LiteralPath $log) { $t = Get-Content -LiteralPath $log -Raw -Encoding UTF8 }; ` +
    `if ($LASTEXITCODE -eq 0) { Write-Output 'VVERIFY_OK'; ` +
    `Write-Output $t.Substring([Math]::Max(0, $t.Length - 300)) } ` +
    `else { Write-Output 'VVERIFY_FAIL'; ` +
    `Write-Output $t.Substring([Math]::Max(0, $t.Length - 1200)) } } }`
  );
}

// ── Pure: parsers ───────────────────────────────────────────────────────

export interface MarkerReport {
  project: string;
  missing: boolean;
  currents: string[];
  newest: string[];
  md: string;
}

export function parseMarkerReport(text: string): MarkerReport[] {
  const out: MarkerReport[] = [];
  const sections = text.split(/^== /m).filter((s) => s.trim());
  for (const sec of sections) {
    const nl = sec.indexOf("\n");
    const header = (nl === -1 ? sec : sec.slice(0, nl)).trim();
    if (header.endsWith("MISSING")) {
      out.push({ project: header.replace(/\s*MISSING$/, ""), missing: true, currents: [], newest: [], md: "" });
      continue;
    }
    const body = nl === -1 ? "" : sec.slice(nl + 1);
    const mdIdx = body.indexOf("-- MD");
    const listing = (mdIdx === -1 ? body : body.slice(0, mdIdx)).split("\n").map((l) => l.trim()).filter(Boolean);
    let md = mdIdx === -1 ? "" : body.slice(mdIdx + 5);
    const endIdx = md.indexOf("-- END");
    if (endIdx !== -1) md = md.slice(0, endIdx);
    out.push({
      project: header,
      missing: false,
      currents: listing.filter((l) => /__CURRENT\b/.test(l)),
      newest: listing.filter((l) => /__NEWEST\b/.test(l)),
      md: md.trim(),
    });
  }
  return out;
}

/**
 * Marker findings for one project folder. The rules are the Owner's own
 * (/preference §4): exactly one __CURRENT; __NEWEST is legacy; _CURRENT.md
 * must name the same version. Agreement is judged by the current folder's
 * numeric prefix appearing in _CURRENT.md - names are long and free-form,
 * the number is the stable part.
 */
export function markerFindings(r: MarkerReport): Finding[] {
  const f: Finding[] = [];
  if (r.missing) {
    f.push({ severity: "medium", text: `The ${r.project} folder is missing from Claude Projects.`, evidence: "not found on the PC", code: "marker-missing" });
    return f;
  }
  if (r.currents.length === 0)
    f.push({ severity: "medium", text: `No folder in ${r.project} carries __CURRENT.`, evidence: "0 marked entries", fix: "Mark the newest version __CURRENT and update _CURRENT.md.", code: "marker-none" });
  if (r.currents.length > 1)
    f.push({
      severity: "high",
      text: `${r.currents.length} folders in ${r.project} carry __CURRENT - two currents is worse than none.`,
      evidence: r.currents.join(" · ").slice(0, 300),
      fix: "Remove __CURRENT from the superseded version (the repair policy does this itself).",
      code: "marker-split",
    });
  if (r.newest.length)
    f.push({ severity: "low", text: `Legacy __NEWEST marker in ${r.project}.`, evidence: r.newest.join(" · ").slice(0, 200), fix: "Strip it; __CURRENT is the marker.", code: "marker-newest" });
  if (r.currents.length === 1) {
    const prefix = r.currents[0].match(/^(\d+)[_-]/)?.[1];
    if (!r.md) {
      f.push({ severity: "low", text: `${r.project} has no readable _CURRENT.md.`, evidence: "empty or missing", code: "marker-md-missing" });
    } else if (prefix && !new RegExp(`(^|[^0-9])${prefix}[_-]`).test(r.md)) {
      f.push({
        severity: "medium",
        text: `${r.project}'s _CURRENT.md does not name the __CURRENT version.`,
        evidence: `marked: ${r.currents[0].slice(0, 80)} · md head: ${r.md.slice(0, 120)}`,
        fix: "Update _CURRENT.md to the marked version.",
        code: "marker-md-stale",
      });
    }
  }
  return f;
}

export interface OrionRepoState {
  found: boolean;
  head: string;
  branch: string;
  dirty: number;
  dirtySample: string[];
  ahead: string;
}

export function parseOrionRepo(text: string): OrionRepoState {
  if (/VREPO_MISSING/.test(text)) return { found: false, head: "", branch: "", dirty: 0, dirtySample: [], ahead: "unknown" };
  const head = text.match(/VREPO_HEAD (\S+)/)?.[1] ?? "";
  const branch = text.match(/VREPO_BRANCH (\S+)/)?.[1] ?? "";
  const dirty = Number(text.match(/VREPO_DIRTY (\d+)/)?.[1] ?? "0");
  const ahead = text.match(/VREPO_AHEAD (\S+)/)?.[1] ?? "unknown";
  const dirtySample = text
    .split("\n")
    .filter((l) => /^\s*(M|A|D|R|C|U|\?\?)\s+/.test(l))
    .slice(0, 5)
    .map((l) => l.trim());
  return { found: true, head, branch, dirty, dirtySample, ahead };
}

export function orionRepoFindings(s: OrionRepoState): Finding[] {
  const f: Finding[] = [];
  if (!s.found) {
    f.push({ severity: "medium", text: "The orion-live folder was not found under Orion.", evidence: "find returned nothing" });
    return f;
  }
  if (!s.head || s.head === "none")
    f.push({ severity: "medium", text: "orion-live is not readable as a git repo.", evidence: "git rev-parse failed" });
  if (s.dirty > 0)
    f.push({
      severity: "medium",
      text: `orion-live has ${s.dirty} uncommitted change${s.dirty === 1 ? "" : "s"} - the deploy may not match the tree.`,
      evidence: s.dirtySample.join(" · ").slice(0, 300),
      fix: "Commit or discard; the deployed site should be reproducible from the repo tip.",
      code: "orion-dirty",
    });
  if (s.ahead !== "0" && s.ahead !== "unknown")
    f.push({
      severity: "medium",
      text: `orion-live is ${s.ahead} commit(s) ahead of its upstream - unpushed work exists in one place only.`,
      evidence: `HEAD ${s.head} on ${s.branch}`,
      fix: "Push; source that exists in one folder on one PC is the condition that lost Acme.",
      code: "orion-ahead",
    });
  return f;
}

/** Sentinel → finding for the Orion verify run. */
export function orionVerifyFindings(text: string): { findings: Finding[]; skip: boolean; runner?: string } {
  const runner = text.match(/VVERIFY_RUNNER (\S+)/)?.[1];
  if (/VVERIFY_MISSING/.test(text))
    return { skip: false, findings: [{ severity: "medium", text: "orion-live not found; verify could not run.", evidence: "find returned nothing" }] };
  if (/VVERIFY_NO_RUNNER/.test(text))
    return { skip: true, findings: [{ severity: "low", text: "Neither pnpm nor npm is reachable from the helper's shell; verify not run.", evidence: "command -v failed for both", fix: "The PATH glob in orionVerifyCommand missed where node lives now - probe the PC and extend it." }] };
  if (/VVERIFY_OK/.test(text)) return { skip: false, findings: [], runner };
  if (/VVERIFY_FAIL/.test(text)) {
    const tail = text.split("VVERIFY_FAIL")[1]?.trim().slice(0, 600) ?? "";
    return { skip: false, runner, findings: [{ severity: "high", text: "Orion's own verify suite fails.", evidence: tail || "no output captured", fix: "Run the verify script in orion-live and read the log.", code: "orion-verify-fail" }] };
  }
  return { skip: true, runner, findings: [{ severity: "low", text: "The verify run returned no sentinel - result unknown.", evidence: text.slice(0, 200) }] };
}

/** Roll a project's gates up to one light. A skip is not a pass. */
export function overallStatus(gates: StepResult[]): ProjectStatus {
  if (gates.some((g) => g.status === "fail")) return "red";
  if (gates.some((g) => g.status === "warn" || g.status === "skip")) return "amber";
  return "green";
}

/** Nightly: due when the Central calendar date has changed. */
export function projCheckDueFrom(lastAt: Date | string | null, now: Date = new Date()): boolean {
  if (!lastAt) return true;
  return centralDateStr(new Date(lastAt)) !== centralDateStr(now);
}

// ── Schema ──────────────────────────────────────────────────────────────

let schemaReady: Promise<boolean> | null = null;

export function ensureProjCheckSchema(): Promise<boolean> {
  if (!schemaReady) {
    schemaReady = (async () => {
      try {
        await db.execute(sql`CREATE TABLE IF NOT EXISTS project_checks (
          id serial PRIMARY KEY,
          project text NOT NULL,
          started_at timestamptz NOT NULL DEFAULT now(),
          finished_at timestamptz,
          status text NOT NULL DEFAULT 'amber',
          gates jsonb NOT NULL DEFAULT '[]',
          error text
        )`);
        // a.112: one nightly pass per Central day, whoever gets there first
        // (the pulse, or the beat's catch-up when the pulse ran out of
        // clock). The claim is the atomic gate; projCheckDue is only the
        // cheap pre-filter.
        await db.execute(sql`CREATE TABLE IF NOT EXISTS project_check_claims (
          day text PRIMARY KEY,
          claimed_by text NOT NULL DEFAULT '',
          claimed_at timestamptz NOT NULL DEFAULT now()
        )`);
        return true;
      } catch (err) {
        console.error("projcheck: schema bootstrap failed", err);
        schemaReady = null;
        return false;
      }
    })();
  }
  return schemaReady;
}

// ── Gate builders (edges) ───────────────────────────────────────────────

function gate(id: string, title: string, findings: Finding[], metrics: Record<string, unknown>, ms: number, skip = false): StepResult {
  return { id, title, status: skip ? "skip" : worst(findings), findings, metrics, repaired: [], ms };
}

function skipGate(id: string, title: string, why: string): StepResult {
  return { id, title, status: "skip", findings: [{ severity: "low", text: why }], metrics: {}, repaired: [], ms: 0 };
}

async function fetchGate(id: string, title: string, url: string, opts: { json?: boolean; requireConfigured?: boolean } = {}): Promise<StepResult> {
  const t0 = Date.now();
  const findings: Finding[] = [];
  const metrics: Record<string, unknown> = { url };
  try {
    const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(12_000) });
    metrics.status = r.status;
    const body = (await r.text()).slice(0, 500);
    if (r.status !== 200)
      findings.push({ severity: "high", text: `${url} answered ${r.status}.`, evidence: body.slice(0, 200), code: "site-status" });
    else if (opts.json || opts.requireConfigured) {
      try {
        const j = JSON.parse(body) as Record<string, unknown>;
        metrics.body = j;
        if (opts.requireConfigured && j.configured !== true)
          findings.push({
            severity: "high",
            text: "The door is open but the building has no power: /api/health does not report configured:true.",
            evidence: body.slice(0, 200),
            code: "health-unconfigured",
          });
      } catch {
        findings.push({ severity: "medium", text: `${url} did not answer JSON.`, evidence: body.slice(0, 120) });
      }
    }
  } catch (err) {
    findings.push({ severity: "high", text: `${url} unreachable.`, evidence: err instanceof Error ? err.message.slice(0, 200) : "fetch failed", code: "site-unreachable" });
  }
  return gate(id, title, findings, metrics, Date.now() - t0);
}

/** Acme's kernel CI, when the repo is configured. Reads runs, never contents. */
async function acmeCiGate(): Promise<StepResult> {
  const repo = process.env.ACME_REPO;
  const token = process.env.GITHUB_TOKEN;
  if (!repo) return skipGate("ci", "Kernel CI", "ACME_REPO is not set; the kernel's CI state is unread. One env var turns this gate on.");
  if (!token) return skipGate("ci", "Kernel CI", "GITHUB_TOKEN is not set.");
  const t0 = Date.now();
  const findings: Finding[] = [];
  const metrics: Record<string, unknown> = { repo };
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}/actions/runs?per_page=1`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
    if (r.status !== 200) {
      findings.push({ severity: "medium", text: `GitHub answered ${r.status} for ${repo}'s workflow runs.`, evidence: (await r.text()).slice(0, 150) });
    } else {
      const j = (await r.json()) as { workflow_runs?: { status: string; conclusion: string | null; head_sha: string; html_url: string }[] };
      const run = j.workflow_runs?.[0];
      if (!run) findings.push({ severity: "low", text: "The kernel repo has no workflow runs." });
      else {
        metrics.run = { status: run.status, conclusion: run.conclusion, sha: run.head_sha.slice(0, 8) };
        if (run.conclusion && run.conclusion !== "success")
          findings.push({ severity: "high", text: `The kernel's latest CI run concluded ${run.conclusion}.`, evidence: run.html_url, code: "ci-fail" });
      }
    }
  } catch (err) {
    findings.push({ severity: "medium", text: "GitHub unreachable for the kernel CI read.", evidence: err instanceof Error ? err.message.slice(0, 150) : "?" });
  }
  return gate("ci", "Kernel CI", findings, metrics, Date.now() - t0);
}

/** One PC call → the marker state of every project folder under `root`. */
export async function readMarkers(root: string = CLAUDE_PROJECTS_DIR): Promise<{ ok: boolean; reports: MarkerReport[]; error?: string }> {
  const r = unwrapPc(await runOnPc("shell", { command: markerCommand(root) }, PC_STEP_TIMEOUT_MS));
  if (r.ok && r.text.includes("== ")) return { ok: true, reports: parseMarkerReport(r.text) };
  return { ok: false, reports: [], error: (r.error ?? r.text).slice(0, 150) };
}

export async function pcAlive(): Promise<boolean> {
  if (!helperConfigured()) return false;
  const seen = await helperLastSeen();
  return seen !== null && seen <= 120;
}

/** The ATLAS board: the real 15 gates, in-process, cookie minted, fix false. */
async function atlasGates(deadline: number): Promise<StepResult[]> {
  const origin = SITES.atlas.origin;
  const cookie = `atlas_session=${await mintSessionToken(sessionSecret(), { ttlMs: HEADLESS_COOKIE_TTL_MS })}`;
  const runners: Record<string, (c: Ctx) => Promise<void>> = {
    version: stepVersion, repo: stepRepo, routes: stepRoutes, auth: stepAuth,
    redteam: stepRedTeam, headers: stepHeaders, secrets: stepSecrets, db: stepDb,
    memory: stepMemory, providers: stepProviders, voice: stepVoice, google: stepGoogle,
    soak: stepSoak, deploys: stepDeploys, crons: stepCrons,
  };
  const out: StepResult[] = [];
  for (const meta of STEPS) {
    if (Date.now() > deadline - 5_000) {
      out.push(skipGate(meta.id, meta.title, "out of time this pass - the on-demand run has the full clock"));
      continue;
    }
    const c: Ctx = { origin, cookie, allowFix: false, findings: [], metrics: {}, repaired: [] };
    const t0 = Date.now();
    try {
      await runners[meta.id]?.(c);
    } catch (err) {
      c.findings.push({
        severity: "high",
        text: `The ${meta.title} gate crashed.`,
        evidence: err instanceof Error ? err.message.slice(0, 200) : "unknown error",
      });
    }
    out.push({ id: meta.id, title: meta.title, status: worst(c.findings), findings: c.findings, metrics: c.metrics, repaired: [], ms: Date.now() - t0 });
  }
  return out;
}

// ── The pass ────────────────────────────────────────────────────────────

export interface ProjCheckSummary {
  project: ProjectName;
  status: ProjectStatus;
  gates: number;
  findings: number;
  ms: number;
}

export interface ProjCheckRunResult {
  ran: ProjCheckSummary[];
  ms: number;
  error?: string;
}

async function storeRun(project: ProjectName, gates: StepResult[], t0: number): Promise<ProjCheckSummary> {
  const status = overallStatus(gates);
  const findings = gates.reduce((n, g) => n + g.findings.length, 0);
  try {
    await db.execute(sql`
      INSERT INTO project_checks (project, started_at, finished_at, status, gates)
      VALUES (${project}, ${new Date(t0).toISOString()}, now(), ${status}, ${JSON.stringify(gates)})
    `);
  } catch (err) {
    console.error(`projcheck: store failed for ${project}`, err);
  }
  return { project, status, gates: gates.length, findings, ms: Date.now() - t0 };
}

/**
 * Run the checks. `only` narrows to one project; the deadline is absolute.
 * Order: markers once (one PC call serves all three), Acme (cheap),
 * Orion (PC-bound), ATLAS last - its board degrades gate by gate rather
 * than all or nothing.
 */
export async function runProjectChecks(opts: { deadlineMs?: number; only?: ProjectName } = {}): Promise<ProjCheckRunResult> {
  const t0 = Date.now();
  const deadline = t0 + (opts.deadlineMs ?? ON_DEMAND_BUDGET_MS);
  if (!(await ensureProjCheckSchema())) return { ran: [], ms: 0, error: "schema" };

  const alive = await pcAlive();
  let markers = new Map<string, StepResult>();
  if (alive) {
    const t = Date.now();
    const r = unwrapPc(await runOnPc("shell", { command: markerCommand() }, PC_STEP_TIMEOUT_MS));
    if (r.ok && r.text.includes("== ")) {
      const reports = parseMarkerReport(r.text);
      markers = new Map(
        reports.map((rep) => {
          const key = rep.project === "Atlas" ? "ATLAS" : rep.project;
          return [key, gate("markers", "Version markers", markerFindings(rep), { currents: rep.currents.length }, Date.now() - t)];
        })
      );
    } else {
      const g = gate("markers", "Version markers", [{ severity: "low", text: "The marker listing failed on the PC.", evidence: (r.error ?? r.text).slice(0, 150) }], {}, Date.now() - t, true);
      markers = new Map(PROJECTS.map((p) => [p, g]));
    }
  } else {
    const g = skipGate("markers", "Version markers", "The PC helper is not connected; folder markers unread this pass.");
    markers = new Map(PROJECTS.map((p) => [p, g]));
  }
  const markerFor = (p: ProjectName): StepResult =>
    markers.get(p) ?? skipGate("markers", "Version markers", "no report for this folder");

  const ran: ProjCheckSummary[] = [];
  const want = (p: ProjectName) => !opts.only || opts.only === p;

  if (want("Acme")) {
    const pt = Date.now();
    const gates: StepResult[] = [
      await fetchGate("site", "Live site", SITES.acme.origin + "/"),
      await fetchGate("health", "Application health", SITES.acme.origin + "/api/health", { requireConfigured: true }),
      await acmeCiGate(),
      markerFor("Acme"),
    ];
    ran.push(await storeRun("Acme", gates, pt));
  }

  if (want("Orion")) {
    const pt = Date.now();
    const gates: StepResult[] = [await fetchGate("site", "Live site", SITES.orion.origin + "/")];
    if (!alive) {
      gates.push(skipGate("repo", "Repo cleanliness", "PC helper not connected."));
      gates.push(skipGate("verify", "Verify suite", "PC helper not connected."));
    } else {
      const rt = Date.now();
      const repo = unwrapPc(await runOnPc("shell", { command: orionRepoCommand() }, PC_STEP_TIMEOUT_MS));
      gates.push(
        repo.ok
          ? gate("repo", "Repo cleanliness", orionRepoFindings(parseOrionRepo(repo.text)), { head: parseOrionRepo(repo.text).head }, Date.now() - rt)
          : gate("repo", "Repo cleanliness", [{ severity: "low", text: "The repo read failed.", evidence: (repo.error ?? "").slice(0, 150) }], {}, Date.now() - rt, true)
      );
      const remaining = deadline - Date.now();
      if (remaining < 30_000) {
        gates.push(skipGate("verify", "Verify suite", "out of time this pass - the on-demand run has the full clock"));
      } else {
        const vt = Date.now();
        const vr = unwrapPc(
          await runOnPc("shell", { command: orionVerifyCommand() }, Math.min(ORION_VERIFY_MAX_MS, remaining - 10_000))
        );
        if (!vr.ok && !vr.text) {
          gates.push(gate("verify", "Verify suite", [{ severity: "low", text: "The verify run did not answer.", evidence: (vr.error ?? "").slice(0, 200) }], {}, Date.now() - vt, true));
        } else {
          const v = orionVerifyFindings(vr.text);
          gates.push(gate("verify", "Verify suite", v.findings, v.runner ? { runner: v.runner } : {}, Date.now() - vt, v.skip));
        }
      }
    }
    gates.push(markerFor("Orion"));
    ran.push(await storeRun("Orion", gates, pt));
  }

  if (want("ATLAS")) {
    const pt = Date.now();
    const gates = await atlasGates(deadline);
    gates.push(markerFor("ATLAS"));
    ran.push(await storeRun("ATLAS", gates, pt));
  }

  return { ran, ms: Date.now() - t0 };
}

/** The pulse due-gate: one cheap query on the mornings nothing is due. */
export async function projCheckDue(): Promise<boolean> {
  if (!(await ensureProjCheckSchema())) return false;
  const rows = (await db.execute(sql`
    SELECT started_at::text AS at FROM project_checks ORDER BY started_at DESC LIMIT 1
  `)) as unknown as { at: string }[];
  return projCheckDueFrom(rows[0]?.at ?? null);
}

/**
 * a.112 - claim today's nightly pass, atomically. The first live morning
 * proved the pulse cannot promise the pass any clock: the cron fired at
 * ~11:19, four Opus prompts ate the rest of the 300 s, and step 7 was
 * killed unrun. So the pass now belongs to whichever caller claims the
 * Central day first - the pulse when it has time, else the beat's
 * catch-up. INSERT ON CONFLICT DO NOTHING is the atomicity (the uptime
 * guard's read-then-insert race, queue §3, is deliberately not repeated).
 */
export async function claimNightly(day: string, by: string): Promise<boolean> {
  if (!(await ensureProjCheckSchema())) return false;
  try {
    const rows = (await db.execute(sql`
      INSERT INTO project_check_claims (day, claimed_by) VALUES (${day}, ${by})
      ON CONFLICT (day) DO NOTHING RETURNING day
    `)) as unknown as { day: string }[];
    return rows.length > 0;
  } catch (err) {
    console.error("projcheck: claim failed", err);
    return false;
  }
}

/**
 * The beat may pick the pass up once the pulse's 11:00 UTC slot has had
 * five minutes' grace. Pure; UTC on purpose - 6:05 AM Central in summer,
 * 5:05 in winter, both fine for "the PC is likelier awake than at 3 AM".
 */
export function catchupWindowOpen(now: Date): boolean {
  return now.getUTCHours() * 60 + now.getUTCMinutes() >= 11 * 60 + 5;
}

/**
 * Until mid-afternoon (20:00 UTC = 2-3 PM Central) a sleeping PC means
 * "wait for a later beat" - the marker and Orion gates are most of the
 * board's value. After that, run anyway: a degraded board beats no board
 * for the day.
 */
export function catchupNeedsPc(now: Date): boolean {
  return now.getUTCHours() < 20;
}

// ── Reads for the view ──────────────────────────────────────────────────

export interface StoredCheck {
  id: number;
  project: string;
  startedAt: string;
  finishedAt: string | null;
  status: ProjectStatus;
  gates: StepResult[];
}

/** Newest stored check per project, in PROJECTS order. */
export async function latestChecks(): Promise<StoredCheck[]> {
  if (!(await ensureProjCheckSchema())) return [];
  const rows = (await db.execute(sql`
    SELECT DISTINCT ON (project) id, project, started_at::text AS started_at,
           finished_at::text AS finished_at, status, gates
    FROM project_checks ORDER BY project, started_at DESC
  `)) as unknown as Record<string, unknown>[];
  const parsed: StoredCheck[] = rows.map((r) => ({
    id: r.id as number,
    project: r.project as string,
    startedAt: r.started_at as string,
    finishedAt: (r.finished_at as string | null) ?? null,
    status: (r.status as ProjectStatus) ?? "amber",
    gates: Array.isArray(r.gates) ? (r.gates as StepResult[]) : [],
  }));
  const order = new Map(PROJECTS.map((p, i) => [p as string, i]));
  return parsed.sort((a, b) => (order.get(a.project) ?? 9) - (order.get(b.project) ?? 9));
}

export async function projCheckStatus(): Promise<{
  lastRunAt: string | null;
  due: boolean;
  projects: { project: string; status: ProjectStatus; findings: number; at: string }[];
}> {
  const latest = await latestChecks();
  const lastRunAt = latest.length ? latest.map((l) => l.startedAt).sort().reverse()[0] : null;
  return {
    lastRunAt,
    due: await projCheckDue(),
    projects: latest.map((l) => ({
      project: l.project,
      status: l.status,
      findings: l.gates.reduce((n, g) => n + g.findings.length, 0),
      at: l.startedAt,
    })),
  };
}
