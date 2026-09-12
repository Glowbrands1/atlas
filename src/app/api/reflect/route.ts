import { NextRequest, NextResponse } from "next/server";
import { db, conversations } from "@/db";
import {
  extractMemories,
  consolidateMemories,
  LEARN_FROM_VOICE,
} from "@/lib/learning";
import { backfillEmbeddings } from "@/lib/embeddings";
import { indexCouncil, indexPc } from "@/lib/ledger";
import { buildDigest, digestDue } from "@/lib/watchdigest";
import { forgeDue, runForge } from "@/lib/forge";
import { and, desc, eq, gte } from "drizzle-orm";

export const maxDuration = 300;

/**
 * ATLAS's reflection pass — bulk learning, meant to run on a schedule
 * (Vercel cron hits this daily; see vercel.json) or on demand.
 * 1. Re-reads recent conversations and extracts new durable memories.
 * 2. Runs a conservative consolidation pass over the whole active memory
 *    set — dedupes near-identical facts and merges fragments.
 */
export async function GET(req: NextRequest) {
  // a.31 - ?only=consolidate runs the dedupe without re-extracting.
  // Consolidation is the half that needs to be run repeatedly while it is
  // being tuned, and re-reading twenty conversations through a model each
  // time to get at it is both slow and a way to add memories you did not
  // mean to add.
  const only = req.nextUrl.searchParams.get("only");
  const skipExtract = only === "consolidate";

  // a.99/a.102 - the Watch digest (build queue 3B), due-gated: a collector
  // pass newer than the last digest, with enough fresh items to pick from.
  // The pulse collects (Sundays, once weekly is due); this route, running
  // the next morning at 08:00 UTC, has the council write and email the
  // digest. It runs FIRST on due mornings so the council gets its full
  // clock (session 39: ~130-160 s; the memory work below tolerates being
  // clipped far better than a digest that falls back to a single model).
  // On the other six mornings digestDue() is one cheap query. A crash here
  // never fails the reflection.
  let watchDigest: Record<string, unknown> | null = null;
  try {
    if (await digestDue()) {
      const r = await buildDigest({ deadlineMs: 200_000 });
      watchDigest = r.digest
        ? { id: r.digest.id, picks: r.digest.picks.length, via: r.via, email: r.email?.status ?? null, ms: r.ms }
        : { error: r.error, ms: r.ms };
    }
  } catch (err) {
    console.error("reflect: watch digest failed", err);
    watchDigest = { skipped: "crashed" };
  }
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  // a.30 - LEARN_FROM_VOICE is the single switch that lets spoken
  // conversations into the evolve pass. It is off until the extraction
  // prompt stops over-saving; flipping it in learning.ts is the whole
  // change, which is why the condition is built here and nowhere else.
  const scope = LEARN_FROM_VOICE
    ? and(
        gte(conversations.updatedAt, cutoff),
        eq(conversations.isTemporary, false)
      )
    : and(
        gte(conversations.updatedAt, cutoff),
        eq(conversations.isTemporary, false),
        eq(conversations.kind, "text")
      );
  const recent = skipExtract
    ? []
    : await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(scope)
        .orderBy(desc(conversations.updatedAt))
        .limit(20);

  let added = 0;
  let scanned = 0;
  for (const conv of recent) {
    try {
      const r = await extractMemories(conv.id);
      added += r.added;
      scanned += r.scanned;
    } catch (err) {
      console.error(`reflect: conversation ${conv.id} failed`, err);
    }
  }

  let consolidation;
  try {
    consolidation = await consolidateMemories();
  } catch (err) {
    console.error("reflect: consolidation failed", err);
    consolidation = {
      scanned: 0,
      deactivated: 0,
      merged: 0,
      skipped: true,
      reason: err instanceof Error ? err.message : "crashed",
    };
  }

  // Embed anything that predates the embeddings feature or slipped past
  // a write-path embed (e.g. transient OpenAI failure). Idempotent.
  let embeddings;
  try {
    embeddings = await backfillEmbeddings(100);
  } catch (err) {
    console.error("reflect: embedding backfill failed", err);
    embeddings = { memories: 0, entries: 0, skipped: "crashed" };
  }

  // a.88 - the Ledger's nightly pass (build queue 2A): new council sessions
  // and changed ledger files on the PC. Unchanged documents cost nothing -
  // the hash decides - and neither origin failing can fail the reflection.
  let ledger: Record<string, unknown>;
  try {
    const council = await indexCouncil();
    const pc = await indexPc();
    ledger = {
      council: council.length,
      pc: { listed: pc.listed, touched: pc.results.length, error: pc.error ?? null },
    };
  } catch (err) {
    console.error("reflect: ledger pass failed", err);
    ledger = { skipped: "crashed" };
  }

  // a.103 - the Skill Forge's weekly pass (build queue item 4), due-gated
  // like the digest. It runs AFTER the ledger pass so the freshest entries
  // are in its material, and it is skipped on mornings the digest ran -
  // the two share this route's 300 s and never fight over it. On the other
  // mornings forgeDue() is one cheap query. A crash never fails the
  // reflection.
  let forge: Record<string, unknown> | null = null;
  try {
    if (watchDigest === null && (await forgeDue())) {
      const r = await runForge();
      forge = { runId: r.runId, proposed: r.proposed, considered: r.considered, error: r.error ?? null, ms: r.ms };
    }
  } catch (err) {
    console.error("reflect: forge pass failed", err);
    forge = { skipped: "crashed" };
  }

  return NextResponse.json({
    conversations: recent.length,
    scanned,
    added,
    consolidation,
    embeddings,
    ledger,
    watchDigest,
    forge,
  });
}
