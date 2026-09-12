import { NextRequest, NextResponse } from "next/server";
import {
  repoStatus,
  listFiles,
  readFile,
  commitFiles,
  mergeBranch,
  deleteBranch,
  CommitRequest,
} from "@/lib/github";
import { assertPrivileged } from "@/lib/authz";

export const maxDuration = 300;

/**
 * ATLAS's git bridge. Auth: middleware admits /api/admin/* only with
 * `Authorization: Bearer CRON_SECRET` (or the Owner's session cookie).
 *
 * POST { op: "status" }
 * POST { op: "ls", ref? }
 * POST { op: "read", path, ref? }
 * POST { op: "commit", branch, baseBranch?, message, files?, deletions? }
 * POST { op: "merge", base, head, message? }
 * POST { op: "delete-branch", branch }
 *
 * a.52 - the kill switch.
 *
 * rate-s43 called this the highest-blast-radius route in the app: full repo
 * write and merge, behind nothing but the session cookie. The write ops now
 * check SELF_EDIT_ENABLED, so the Owner can close them from the Vercel dashboard
 * with no deploy and no code change - which is the property that matters when
 * the thing you want to stop is already running.
 *
 * It DEFAULTS TO OPEN, deliberately and not silently. Defaulting closed would
 * have locked the bridge the moment this merged, including the bridge that
 * merged it. The honest description is: this is a switch the Owner can throw, not a
 * wall that is already up. Set SELF_EDIT_ENABLED=false to throw it.
 *
 * Reads are never gated. Being able to see the source is not the risk.
 */
const WRITE_OPS = new Set(["commit", "merge", "delete-branch"]);

export function selfEditEnabled(): boolean {
  const v = (process.env.SELF_EDIT_ENABLED ?? "true").toLowerCase();
  return v !== "false" && v !== "off" && v !== "0";
}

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

  if (typeof op === "string" && WRITE_OPS.has(op) && !selfEditEnabled()) {
    console.warn("[admin/git] refused write op while SELF_EDIT_ENABLED is off:", op);
    return NextResponse.json(
      {
        error:
          "self-edit is switched off. Set SELF_EDIT_ENABLED=true in the Vercel project to allow commit, merge and delete-branch again.",
        op,
      },
      { status: 403 }
    );
  }

  try {
    switch (op) {
      case "status":
        return NextResponse.json(await repoStatus());
      case "ls":
        return NextResponse.json(
          await listFiles(typeof body.ref === "string" ? body.ref : "main")
        );
      case "read": {
        if (typeof body.path !== "string")
          return NextResponse.json({ error: "path required" }, { status: 400 });
        const file = await readFile(
          body.path,
          typeof body.ref === "string" ? body.ref : "main"
        );
        return file
          ? NextResponse.json(file)
          : NextResponse.json({ error: "not found" }, { status: 404 });
      }
      case "commit":
        return NextResponse.json(
          await commitFiles(body as unknown as CommitRequest)
        );
      case "merge": {
        if (typeof body.base !== "string" || typeof body.head !== "string")
          return NextResponse.json(
            { error: "base and head required" },
            { status: 400 }
          );
        return NextResponse.json(
          await mergeBranch(
            body.base,
            body.head,
            typeof body.message === "string" ? body.message : undefined
          )
        );
      }
      case "delete-branch": {
        if (typeof body.branch !== "string")
          return NextResponse.json({ error: "branch required" }, { status: 400 });
        return NextResponse.json(await deleteBranch(body.branch));
      }
      default:
        return NextResponse.json({ error: `unknown op: ${op}` }, { status: 400 });
    }
  } catch (err) {
    console.error("admin/git error", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "internal error" },
      { status: 500 }
    );
  }
}
