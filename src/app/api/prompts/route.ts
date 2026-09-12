import { NextRequest, NextResponse } from "next/server";
import { db, scheduledPrompts } from "@/db";
import { desc, eq } from "drizzle-orm";

/** Scheduled prompts (Automations). GET list · POST create · PATCH update/toggle. */

export async function GET() {
  const rows = await db
    .select()
    .from(scheduledPrompts)
    .orderBy(desc(scheduledPrompts.enabled), scheduledPrompts.name);
  return NextResponse.json({ prompts: rows });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object")
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });

  const name = typeof body.name === "string" ? body.name.trim() : "";
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  const cadence = ["daily", "weekly", "monthly"].includes(String(body.cadence))
    ? String(body.cadence)
    : "daily";
  if (!name || !prompt)
    return NextResponse.json({ error: "name and prompt required" }, { status: 400 });

  const [row] = await db
    .insert(scheduledPrompts)
    .values({ name, prompt, cadence, enabled: body.enabled !== false })
    .returning();

  return NextResponse.json({ prompt: row });
}

export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || typeof body.id !== "number")
    return NextResponse.json({ error: "id required" }, { status: 400 });

  const patch: Record<string, unknown> = {};
  if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
  if (typeof body.name === "string" && body.name.trim()) patch.name = body.name.trim();
  if (typeof body.prompt === "string" && body.prompt.trim())
    patch.prompt = body.prompt.trim();
  if (["daily", "weekly", "monthly"].includes(String(body.cadence)))
    patch.cadence = String(body.cadence);
  if (!Object.keys(patch).length)
    return NextResponse.json({ error: "nothing to update" }, { status: 400 });

  await db.update(scheduledPrompts).set(patch).where(eq(scheduledPrompts.id, body.id));
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const id = Number(req.nextUrl.searchParams.get("id"));
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  await db.delete(scheduledPrompts).where(eq(scheduledPrompts.id, id));
  return NextResponse.json({ ok: true });
}
