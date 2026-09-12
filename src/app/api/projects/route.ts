import { NextRequest, NextResponse } from "next/server";
import { db, projects, projectEntries } from "@/db";
import { desc, eq, inArray, sql } from "drizzle-orm";

/** Projects hub. GET → projects + recent entries · POST → create project. */

export async function GET() {
  const projs = await db
    .select()
    .from(projects)
    .orderBy(desc(projects.updatedAt));

  const ids = projs.map((p) => p.id);
  const entries = ids.length
    ? await db
        .select()
        .from(projectEntries)
        .where(inArray(projectEntries.projectId, ids))
        .orderBy(desc(projectEntries.createdAt))
        .limit(120)
    : [];

  return NextResponse.json({ projects: projs, entries });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object")
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) return NextResponse.json({ error: "name required" }, { status: 400 });

  const [existing] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(sql`lower(${projects.name}) = lower(${name})`)
    .limit(1);
  if (existing)
    return NextResponse.json({ error: "a project with that name exists" }, { status: 409 });

  const [row] = await db
    .insert(projects)
    .values({
      name,
      status: ["active", "paused", "completed", "archived"].includes(String(body.status))
        ? String(body.status)
        : "active",
      summary: typeof body.summary === "string" ? body.summary.trim() : "",
      details: typeof body.details === "string" ? body.details.trim() : "",
    })
    .returning();

  return NextResponse.json({ project: row });
}

export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || typeof body.id !== "number")
    return NextResponse.json({ error: "id required" }, { status: 400 });

  const patch: Record<string, unknown> = { updatedAt: new Date() };
  if (["active", "paused", "completed", "archived"].includes(String(body.status)))
    patch.status = String(body.status);
  if (typeof body.summary === "string") patch.summary = body.summary;
  if (typeof body.details === "string") patch.details = body.details;

  await db.update(projects).set(patch).where(eq(projects.id, body.id));
  return NextResponse.json({ ok: true });
}
