import { NextRequest, NextResponse } from "next/server";
import { db, calendarSources } from "@/db";
import { eq } from "drizzle-orm";
import { syncSource } from "@/lib/calendar-sync";

export const maxDuration = 60;

/** Saved ICS feeds that re-sync on ATLAS's pulse. */
export async function GET() {
  const sources = await db.select().from(calendarSources).orderBy(calendarSources.id);
  // Never leak the secret URL back to the client in full.
  return NextResponse.json({
    sources: sources.map((s) => ({
      ...s,
      url: s.url.replace(/(private-)[a-z0-9]+/i, "$1••••••"),
    })),
  });
}

/** POST { name, url } → save + first sync. POST { id, sync: true } → re-sync now. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ error: "invalid JSON" }, { status: 400 });

  if (body.sync && Number.isInteger(Number(body.id))) {
    const result = await syncSource(Number(body.id));
    return NextResponse.json(result);
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  const url =
    typeof body.url === "string"
      ? body.url.trim().replace(/^webcal:\/\//i, "https://")
      : "";
  if (!name || !/^https:\/\//i.test(url))
    return NextResponse.json({ error: "name and https/webcal url required" }, { status: 400 });

  const [existing] = await db
    .select({ id: calendarSources.id })
    .from(calendarSources)
    .where(eq(calendarSources.url, url))
    .limit(1);

  let id: number;
  if (existing) {
    id = existing.id;
    await db
      .update(calendarSources)
      .set({ name, enabled: true })
      .where(eq(calendarSources.id, id));
  } else {
    const [row] = await db
      .insert(calendarSources)
      .values({ name, url })
      .returning({ id: calendarSources.id });
    id = row.id;
  }

  const result = await syncSource(id);
  return NextResponse.json(result);
}

/** DELETE { id } → remove a source (already-imported events stay). */
export async function DELETE(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const id = Number(body?.id);
  if (!Number.isInteger(id))
    return NextResponse.json({ error: "bad id" }, { status: 400 });
  await db.delete(calendarSources).where(eq(calendarSources.id, id));
  return NextResponse.json({ ok: true });
}
