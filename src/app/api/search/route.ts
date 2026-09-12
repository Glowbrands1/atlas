import { NextRequest, NextResponse } from "next/server";
import { searchEverything } from "@/lib/search";

/**
 * a.86 - GET /api/search?q=dentist → matching messages (with their
 * conversation) and memories. Session-gated by proxy.ts like every other
 * route; nothing here is reachable without the atlas_session cookie.
 */
export async function GET(req: NextRequest) {
  const q = (req.nextUrl.searchParams.get("q") ?? "").slice(0, 200);
  const limit = Number(req.nextUrl.searchParams.get("limit") ?? 20);
  try {
    const r = await searchEverything(q, Number.isFinite(limit) ? limit : 20);
    return NextResponse.json(r);
  } catch (err) {
    console.error("search failed", err);
    return NextResponse.json({ error: "search failed" }, { status: 500 });
  }
}
