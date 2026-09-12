import { NextResponse } from "next/server";
import { providerStatus } from "@/lib/providers";
import { db, memories, projects, preferences } from "@/db";
import { sql } from "drizzle-orm";
import pkg from "../../../../package.json";

export async function GET() {
  // The three counts are independent — run them together, not one-after-another.
  // This route is on the hot path (the shell loads it on every page) so the
  // serial round-trips it used to do were pure added latency.
  const [[memCount], [projCount], [prefCount]] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int` }).from(memories),
    db.select({ n: sql<number>`count(*)::int` }).from(projects),
    db.select({ n: sql<number>`count(*)::int` }).from(preferences),
  ]);

  return NextResponse.json({
    version: pkg.version,
    providers: providerStatus(),
    memory: {
      memories: memCount.n,
      projects: projCount.n,
      preferences: prefCount.n,
    },
  });
}
