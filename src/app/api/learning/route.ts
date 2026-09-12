import { NextResponse } from "next/server";
import { db, memories } from "@/db";
import { desc, eq, sql } from "drizzle-orm";

/**
 * Learning feed — what ATLAS has recently learned and applied about the Owner.
 * Recent memories (all sources), source breakdown, and consolidation stats.
 */
export async function GET() {
  const [recent, bySource, totals] = await Promise.all([
    db
      .select()
      .from(memories)
      .where(eq(memories.active, true))
      .orderBy(desc(memories.createdAt))
      .limit(40),
    db
      .select({ source: memories.source, n: sql<number>`count(*)::int` })
      .from(memories)
      .where(eq(memories.active, true))
      .groupBy(memories.source)
      .orderBy(desc(sql`count(*)`)),
    db
      .select({
        active: sql<number>`count(*) filter (where ${memories.active})::int`,
        archived: sql<number>`count(*) filter (where not ${memories.active})::int`,
        merged: sql<number>`count(*) filter (where ${memories.source} = 'consolidation')::int`,
      })
      .from(memories),
  ]);

  return NextResponse.json({
    recent,
    bySource,
    totals: totals[0] ?? { active: 0, archived: 0, merged: 0 },
  });
}
