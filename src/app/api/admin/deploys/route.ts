import { NextRequest, NextResponse } from "next/server";
import { assertPrivileged } from "@/lib/authz";

export const maxDuration = 60;

/**
 * ATLAS's deploy observatory (s22): list recent Vercel deployments and read
 * a deployment's build logs. The dashboard hides build logs from synthetic
 * clicks, so ATLAS reads them straight from the Vercel API with her own
 * token instead. Auth: middleware admits /api/admin/* only with the Owner's
 * session cookie (or Bearer CRON_SECRET) - same gate as the git bridge.
 *
 * POST { op: "list", limit? }
 * POST { op: "logs", id }   // deployment uid (dpl_...)
 */
const API = "https://api.vercel.com";
// No hardcoded fallbacks (starter kit shipped foreign project/team ids here).
const TEAM = process.env.VERCEL_TEAM_ID ?? "";
const PROJECT = process.env.VERCEL_PROJECT_ID ?? "";

async function vc(path: string): Promise<unknown> {
  const token = process.env.VERCEL_TOKEN;
  if (!token) throw new Error("VERCEL_TOKEN is not configured");
  if (!PROJECT) throw new Error("VERCEL_PROJECT_ID is not configured");
  const sep = path.includes("?") ? "&" : "?";
  const teamQs = TEAM ? `${sep}teamId=${TEAM}` : "";
  const res = await fetch(`${API}${path}${teamQs}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok)
    throw new Error(
      `Vercel ${res.status}: ${(await res.text()).slice(0, 200)}`
    );
  return res.json();
}

export async function POST(req: NextRequest) {
  const deny = await assertPrivileged(req);
  if (deny) return deny;
  let body: { op?: string; id?: string; limit?: number };
  try {
    body = (await req.json()) as { op?: string; id?: string; limit?: number };
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }
  // VERCEL_TOKEN is "expected", not "required" (see env.ts): the deploy
  // observatory is an optional feature that is simply OFF when the token is
  // absent, exactly like voice or the PC helper. Returning 500 for that made
  // the Settings page log a failed-resource error on every load and read to
  // any monitor like a real outage. A missing token is a normal off-state, so
  // answer 200 with an empty, self-describing payload; the client already
  // renders that as "—". A 500 is reserved for a token that IS set and still
  // failed - a genuine fault worth surfacing.
  if (!process.env.VERCEL_TOKEN || !PROJECT) {
    return NextResponse.json({ configured: false, deployments: [], lines: [] });
  }
  try {
    if (body.op === "list") {
      const d = (await vc(
        `/v6/deployments?projectId=${PROJECT}&limit=${Math.min(20, body.limit ?? 6)}`
      )) as { deployments?: Array<Record<string, unknown>> };
      return NextResponse.json({
        deployments: (d.deployments ?? []).map((x) => {
          const meta = (x.meta ?? {}) as Record<string, unknown>;
          return {
            uid: x.uid,
            state: x.state,
            created: x.created,
            message: meta.githubCommitMessage,
            sha: meta.githubCommitSha,
          };
        }),
      });
    }
    if (body.op === "logs" && typeof body.id === "string") {
      const events = (await vc(
        `/v2/deployments/${encodeURIComponent(body.id)}/events?builds=1&limit=300`
      )) as Array<{ type?: string; payload?: { text?: string } }>;
      const lines = (Array.isArray(events) ? events : [])
        .map((e) => e.payload?.text ?? "")
        .filter(Boolean);
      return NextResponse.json({ lines });
    }
    return NextResponse.json({ error: "unknown op" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "deploys error" },
      { status: 500 }
    );
  }
}
