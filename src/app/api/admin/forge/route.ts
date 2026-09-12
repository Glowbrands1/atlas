import { NextRequest, NextResponse } from "next/server";
import { assertPrivileged } from "@/lib/authz";
import {
  approveProposal,
  declineProposal,
  forgeDue,
  forgeStatus,
  lastRun,
  listProposals,
  runForge,
  updateDraft,
} from "@/lib/forge";

export const maxDuration = 300;

/**
 * a.103 - the Skill Forge's door (build queue item 4).
 *
 * Auth: proxy.ts admits /api/admin/* with the CRON_SECRET bearer or the Owner's
 * session cookie. Nothing here touches the world outside ATLAS except through
 * the PC helper (write one folder, zip it) and the outbox (text the Owner) -
 * and installing a skill is the Owner's click alone, always.
 *
 * POST { op: "status" }
 * POST { op: "run" }                 - the weekly pass, on demand
 * POST { op: "last_run" }            - a.104: the newest run, raw reply included
 * POST { op: "proposals", limit? }
 * POST { op: "approve", id }         - write SKILL.md + .skill on the PC, ring, log
 * POST { op: "decline", id }
 * POST { op: "draft", id, draft }    - the Owner's edit, kept only while proposed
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
  const op = body.op;
  const num = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : undefined;
  try {
    switch (op) {
      case "status":
        return NextResponse.json(await forgeStatus());
      case "last_run":
        // a.104 - the raw reply and rejection notes of the newest run.
        return NextResponse.json({ run: await lastRun() });
      case "run":
        return NextResponse.json(await runForge());
      case "proposals":
        return NextResponse.json({
          proposals: await listProposals(num(body.limit)),
          due: await forgeDue(),
        });
      case "approve": {
        const id = num(body.id);
        if (id === undefined) return NextResponse.json({ error: "id required" }, { status: 400 });
        const r = await approveProposal(id);
        return NextResponse.json(r, { status: r.ok ? 200 : 400 });
      }
      case "decline": {
        const id = num(body.id);
        if (id === undefined) return NextResponse.json({ error: "id required" }, { status: 400 });
        return NextResponse.json({ ok: await declineProposal(id) });
      }
      case "draft": {
        const id = num(body.id);
        if (id === undefined || typeof body.draft !== "string")
          return NextResponse.json({ error: "id and draft required" }, { status: 400 });
        const ok = await updateDraft(id, body.draft);
        return NextResponse.json(
          ok ? { ok } : { ok, error: "that draft is not a valid SKILL.md (frontmatter with name and description, then a body)" },
          { status: ok ? 200 : 400 }
        );
      }
      default:
        return NextResponse.json({ error: `unknown op: ${op}` }, { status: 400 });
    }
  } catch (err) {
    console.error("admin/forge error", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "internal error" },
      { status: 500 }
    );
  }
}
