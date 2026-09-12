import { NextRequest, NextResponse } from "next/server";
import { claimNext, submitResult } from "@/lib/helper";
import { timingSafeStringEqual } from "@/lib/auth";

export const maxDuration = 30;

/**
 * Daemon-facing endpoint for the PC helper (s22, a.16).
 * Auth: Bearer HELPER_SECRET (also gated in src/proxy.ts). The daemon on
 * the Owner's PC makes ONLY outbound calls here — never the other way round.
 *
 * POST { op: "next" }              → claim the next queued command, or {}
 * POST { op: "result", id, ok, result }
 */
export async function POST(req: NextRequest) {
  const secret = process.env.HELPER_SECRET;
  if (!secret)
    return NextResponse.json({ error: "helper not configured" }, { status: 503 });
  if (!timingSafeStringEqual(req.headers.get("authorization") ?? "", "Bearer " + secret))
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: {
    op?: string;
    id?: string;
    ok?: boolean;
    result?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }

  try {
    if (body.op === "next") {
      const cmd = await claimNext();
      return NextResponse.json({ command: cmd });
    }
    if (body.op === "result" && typeof body.id === "string") {
      await submitResult(body.id, body.ok === true, body.result ?? null);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: "unknown op" }, { status: 400 });
  } catch (err) {
    console.error("helper route error", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "helper error" },
      { status: 500 }
    );
  }
}
