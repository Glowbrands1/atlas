import { NextRequest, NextResponse } from "next/server";
import { fetchIcs, importIcsText } from "@/lib/calendar-sync";

export const maxDuration = 60;

/**
 * ICS calendar import. POST { url } (webcal/https feed) or { ics } (raw text).
 * Duplicate (title, startsAt) pairs are skipped, so re-importing is safe.
 * To keep a feed syncing automatically, save it via /api/calendar/sources.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object")
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });

  let ics = typeof body.ics === "string" ? body.ics : "";
  if (!ics && typeof body.url === "string" && body.url.trim()) {
    try {
      ics = await fetchIcs(body.url);
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "could not fetch the feed" },
        { status: 400 }
      );
    }
  }

  if (!ics.includes("BEGIN:VEVENT"))
    return NextResponse.json(
      { error: "no events found — is this an ICS calendar?" },
      { status: 400 }
    );

  const stats = await importIcsText(ics);
  return NextResponse.json(stats);
}
