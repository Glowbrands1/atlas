import { NextRequest, NextResponse } from "next/server";
import { db, memories } from "@/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { embedRow } from "@/lib/embeddings";
import { parseMemoryPatch, needsReembed } from "@/lib/memorypatch";

/** Memory browser. GET ?q=search&category=preference → items + per-category counts. */
export async function GET(req: NextRequest) {
  const q = (req.nextUrl.searchParams.get("q") ?? "").trim();
  const category = (req.nextUrl.searchParams.get("category") ?? "").trim();

  // a.65: the sweep for E8 could only see active memories, because this
  // filter is unconditional - so an audit of "everything ATLAS believes" was
  // quietly an audit of 821 of 1,068. ?inactive=1 opens the other 247.
  const includeInactive = req.nextUrl.searchParams.get("inactive") === "1";
  const conds = includeInactive ? [] : [eq(memories.active, true)];
  if (category) conds.push(eq(memories.category, category));
  if (q) {
    const tokens = q
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 1)
      .slice(0, 12);
    if (tokens.length) {
      const tsQuery = tokens.map((t) => `${t}:*`).join(" & ");
      conds.push(
        sql`to_tsvector('english', ${memories.content}) @@ to_tsquery('english', ${tsQuery})`
      );
    }
  }

  const [items, counts] = await Promise.all([
    db
      .select()
      .from(memories)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(memories.importance), desc(memories.updatedAt))
      .limit(150),
    db
      .select({ category: memories.category, n: sql<number>`count(*)::int` })
      .from(memories)
      .where(eq(memories.active, true))
      .groupBy(memories.category)
      .orderBy(desc(sql`count(*)`)),
  ]);

  return NextResponse.json({ items, counts });
}

/**
 * a.65 (E8): correct or retire one memory.
 *
 * Nothing could do this before - the page is a browser, this route was GET
 * only, and no tool touches a stored memory. a.62's missing year had already
 * written two memories a year behind reality and there was no way to fix
 * them.
 *
 * Session-gated like every other route, and deliberately NOT given to ATLAS as
 * a tool: see the note at the top of src/lib/memorypatch.ts for why a
 * self-editing memory is the wrong thing to hand a model that reads the Owner's
 * email.
 */
export async function PATCH(req: NextRequest) {
  const parsed = parseMemoryPatch(await req.json().catch(() => null));
  if (!parsed.ok || !parsed.patch)
    return NextResponse.json({ error: "invalid patch", invalid: parsed.issues }, { status: 400 });

  const { id, content, active } = parsed.patch;
  const fields: Record<string, unknown> = { updatedAt: new Date() };
  if (content !== undefined) fields.content = content;
  if (active !== undefined) fields.active = active;

  const [row] = await db
    .update(memories)
    .set(fields)
    .where(eq(memories.id, id))
    .returning({ id: memories.id, content: memories.content, active: memories.active });

  if (!row) return NextResponse.json({ error: "no memory #" + id }, { status: 404 });

  // Retrieval matches on the vector, not the text. Skipping this would leave
  // the Memory page showing the correction while ATLAS still recalls the
  // sentence it replaced.
  if (needsReembed(parsed.patch)) await embedRow("memories", id, row.content);

  return NextResponse.json({ ok: true, memory: row, reembedded: needsReembed(parsed.patch) });
}
