import { NextResponse } from "next/server";
import { runDaveCheck } from "@/lib/dave";

export const maxDuration = 60;

/**
 * GET /api/dave — run Dave, ATLAS's fast self-check, and return the report.
 * Session-gated by proxy.ts. Read-only: Dave reports, it changes nothing.
 */
export async function GET() {
  try {
    return NextResponse.json(await runDaveCheck());
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "self-check failed" },
      { status: 500 }
    );
  }
}
