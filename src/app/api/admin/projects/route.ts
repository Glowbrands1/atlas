import { NextRequest, NextResponse } from "next/server";
import { assertPrivileged } from "@/lib/authz";
import {
  latestChecks,
  projCheckStatus,
  runProjectChecks,
  ON_DEMAND_BUDGET_MS,
  PROJECTS,
  type ProjectName,
} from "@/lib/projcheck";
import {
  applyRepair,
  declineRepair,
  listRepairs,
  rehearseRepair,
  revertRepair,
  runRepairs,
} from "@/lib/projrepair";

export const maxDuration = 300;

/**
 * a.106 - the headless project checks' door (build queue item 5A).
 *
 * Auth: proxy.ts admits /api/admin/* with the CRON_SECRET bearer or the Owner's
 * session cookie. Read-only against the world: the pass probes sites,
 * reads git state and folder markers through the PC helper, and runs
 * ATLAS's own gates with fix:false.
 *
 * a.109 (part B) adds the repair policy behind the same door: `repair`
 * plans from the latest stored checks, does the reversible marker fixes
 * itself and queues the rest; `apply` is the Owner's click on a proposed patch;
 * `revert` undoes an auto repair from its own record; `rehearse` is the
 * 5B acceptance on a scratch copy (real folders untouched).
 *
 * POST { op: "status" }
 * POST { op: "run", project?, repair? } - the nightly pass, on demand (optionally one project;
 *                                         repair:true runs the policy right after)
 * POST { op: "latest" }                 - newest stored check per project, gates included
 * POST { op: "repair" }                 - plan + execute the policy over the latest checks
 * POST { op: "repairs" }                - the repair rows, newest first
 * POST { op: "apply" | "decline" | "revert", id }
 * POST { op: "rehearse" }               - scratch-copy acceptance run
 */
export async function POST(req: NextRequest) {
  const deny = await assertPrivileged(req);
  if (deny) return deny;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }
  try {
    switch (body.op) {
      case "status":
        return NextResponse.json(await projCheckStatus());
      case "latest":
        return NextResponse.json({ checks: await latestChecks() });
      case "run": {
        const only =
          typeof body.project === "string" && (PROJECTS as readonly string[]).includes(body.project)
            ? (body.project as ProjectName)
            : undefined;
        const checks = await runProjectChecks({ deadlineMs: ON_DEMAND_BUDGET_MS, only });
        if (body.repair === true) {
          const repairs = await runRepairs({ deadlineMs: 50_000 });
          return NextResponse.json({ ...checks, repairs });
        }
        return NextResponse.json(checks);
      }
      case "repair":
        return NextResponse.json(await runRepairs({}));
      case "repairs":
        return NextResponse.json({ repairs: await listRepairs() });
      case "apply":
        return NextResponse.json(await applyRepair(Number(body.id)));
      case "decline":
        return NextResponse.json({ ok: await declineRepair(Number(body.id)) });
      case "revert":
        return NextResponse.json(await revertRepair(Number(body.id)));
      case "rehearse":
        return NextResponse.json(await rehearseRepair());
      default:
        return NextResponse.json({ error: `unknown op: ${body.op}` }, { status: 400 });
    }
  } catch (err) {
    console.error("admin/projects error", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "internal error" },
      { status: 500 }
    );
  }
}
