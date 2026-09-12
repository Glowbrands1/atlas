import { NextResponse } from "next/server";
import { runUptimeChecks, uptimeSummary } from "@/lib/uptime";

export const maxDuration = 60;

/**
 * a.78 - the Status page's data. Session-gated by proxy.ts like every other
 * /api route; the public door for the pinger is /api/beat, which runs the
 * same checks on its own cadence.
 *
 *   GET            -> summary for every site (uptime %, latency, incidents)
 *   POST {op:"check"} -> run a round now, ignoring the cadence guard
 */
export async function GET() {
  return NextResponse.json(await uptimeSummary());
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { op?: string };
  if (body.op !== "check")
    return NextResponse.json({ error: "unknown op" }, { status: 400 });
  const run = await runUptimeChecks(true);
  return NextResponse.json(run);
}
