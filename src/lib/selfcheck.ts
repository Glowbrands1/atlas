/**
 * The checks Dave and run_diagnostics BOTH run, defined once.
 *
 * s08. The bug this file exists to kill: on 2026-09-05 Owner asked ATLAS to
 * check herself, and got two answers in the same breath — Dave said
 * "all-clear, 100/100, 13 checks passed" while run_diagnostics said three
 * subsystems were down. Both were reporting honestly about what they looked
 * at. They looked at different things:
 *
 *   - Dave had NO GitHub check at all, so a dead self-edit bridge was
 *     invisible to it. A self-modifying system whose self-check cannot see
 *     its own hands is the one blind spot that matters most.
 *   - Dave's deploy check returned status "info", and info does not dock
 *     points. So "no Vercel token — self-deploy off" scored the same as
 *     "deploys work". A grade that cannot go down is not a grade.
 *   - Neither counted the council's outside seats, so a council running
 *     three internal Claude personas looked identical to a real one.
 *
 * The fix is not "add three checks to Dave" — that leaves two lists to keep
 * in step, and they would drift again the first time one was edited. The
 * three checks live HERE, return one shape, and both callers render the same
 * verdict from the same probe.
 *
 * WHAT COUNTS AS A FAILURE, AND WHY IT IS NOT "info". A missing token for a
 * capability ATLAS actively offers ("I'll propose that on a preview branch")
 * is a broken promise, not a preference. env.ts already grades GITHUB_TOKEN
 * and VERCEL_TOKEN as "expected", so this file agrees with it: unconfigured
 * is a warn, configured-but-broken is a fail, and only genuinely optional
 * things stay info.
 *
 * Every probe here is READ-ONLY. Dave's own test asserts Dave never mutates,
 * and Dave imports this file.
 */
import { listFiles } from "./github";
import { deployAvailable } from "./vercel";
import { providerStatus } from "./providers";
import { isCouncilSeat, SEATS } from "./seats";

export type CheckStatus = "ok" | "warn" | "fail" | "info";

export interface SelfCheck {
  /** Stable id, so a caller can find one check without matching on prose. */
  id: "self-edit" | "deploy" | "council";
  label: string;
  status: CheckStatus;
  /** One line, written for Owner rather than for a log. */
  detail: string;
  /** What they would actually do about it, when there is something to do. */
  fix?: string;
}

/**
 * Can ATLAS read her own source?
 *
 * This calls GitHub rather than checking that the variable is non-empty. A
 * token that is present, expired and rejected reads as "configured" to a
 * presence check, which is exactly the failure a self-check exists to catch.
 */
export async function checkSelfEdit(): Promise<SelfCheck> {
  const label = "Self-edit bridge";
  if (!process.env.GITHUB_TOKEN)
    return {
      id: "self-edit",
      label,
      status: "warn",
      detail:
        "no GITHUB_TOKEN — ATLAS cannot read, branch or commit her own code, so every offer to propose a fix on a preview branch is a promise she can't keep",
      fix: "add GITHUB_TOKEN in Vercel (a fine-grained PAT scoped to YOUR-GITHUB-USER/atlas, Contents: read+write)",
    };
  try {
    const l = await listFiles("main");
    return {
      id: "self-edit",
      label,
      status: "ok",
      detail: `repo readable — ${l.files.length} files on main`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message.slice(0, 140) : "unknown error";
    return {
      id: "self-edit",
      label,
      status: "fail",
      detail: `GITHUB_TOKEN is set but the repo would not open: ${msg}`,
      fix: "the token is probably expired or scoped to the wrong repo — reissue it and update GITHUB_TOKEN in Vercel",
    };
  }
}

/** Can anything ATLAS proposes actually ship? */
export function checkDeploy(): SelfCheck {
  const label = "Deploy hook";
  if (deployAvailable())
    return {
      id: "deploy",
      label,
      status: "ok",
      detail: "Vercel token and project id configured — previews and production deploys are reachable",
    };
  const missing = [
    process.env.VERCEL_TOKEN ? null : "VERCEL_TOKEN",
    process.env.VERCEL_PROJECT_ID ? null : "VERCEL_PROJECT_ID",
  ].filter(Boolean);
  return {
    id: "deploy",
    label,
    status: "warn",
    detail: `${missing.join(" and ")} missing — nothing ATLAS writes can ship, and the deploy log reader is dark (a git push still deploys)`,
    fix: "add them in Vercel, or run scripts/set-vercel-env.ps1 which uploads both from .env.local",
  };
}

/**
 * Is the council a real council?
 *
 * With no outside key, council.ts runs "solo" — Claude playing analyst,
 * skeptic and visionary. That is a deliberate, documented fallback and it
 * still produces a useful answer, so it is a warn rather than a fail. It is
 * NOT "ok": the Devil's Advocate phase requires a non-Claude seat, so with
 * no outside seats the challenge phase cannot run at all, and a deliberation
 * that was never challenged should not look identical to one that was.
 */
export function checkCouncil(): SelfCheck {
  const label = "Council seats";
  const live = providerStatus().filter((p) => isCouncilSeat(p.id) && p.available);
  if (live.length)
    return {
      id: "council",
      label,
      status: "ok",
      detail: `${live.length} outside seat(s) live: ${live.map((p) => p.id).join(", ")} — the Devil's Advocate phase can run`,
    };
  const free = SEATS.filter((s) => s.council && s.cost === "free tier")
    .map((s) => s.id)
    .slice(0, 4);
  return {
    id: "council",
    label,
    status: "warn",
    detail:
      "no outside seats — the council is Claude arguing with itself in three hats, and the Devil's Advocate phase cannot run (it needs a non-Claude model)",
    fix: free.length
      ? `add one free key to turn it into a real council: ${free.join(", ")} — scripts/add-seat-key.ps1 -Seat <id>`
      : "add any council provider key in Vercel",
  };
}

/** All three, in the order they matter. */
export async function runSelfChecks(): Promise<SelfCheck[]> {
  const [selfEdit] = await Promise.all([checkSelfEdit()]);
  return [selfEdit, checkDeploy(), checkCouncil()];
}
