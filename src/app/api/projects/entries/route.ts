import { NextRequest, NextResponse } from "next/server";
import { db, projects, projectEntries } from "@/db";
import { eq } from "drizzle-orm";
import { embedRow } from "@/lib/embeddings";

/** POST → add an entry (note/decision/update/task) to a project. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object")
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });

  const projectId = Number(body.projectId);
  const content = typeof body.content === "string" ? body.content.trim() : "";
  if (!projectId || !content)
    return NextResponse.json(
      { error: "projectId and content required" },
      { status: 400 }
    );

  const kind = ["note", "decision", "update", "task"].includes(String(body.kind))
    ? String(body.kind)
    : "note";

  const [row] = await db
    .insert(projectEntries)
    .values({ projectId, kind, content })
    .returning();

  await embedRow("project_entries", row.id, content);

  await db
    .update(projects)
    .set({ updatedAt: new Date() })
    .where(eq(projects.id, projectId));

  return NextResponse.json({ entry: row });
}
