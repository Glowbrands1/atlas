import { db, memories } from "@/db";
import { sql } from "drizzle-orm";
import { embedRow } from "./embeddings";
import { MEMORY_CATEGORIES } from "./categories";

/**
 * Shared memory-write helpers - the importance clamp, the category
 * normaliser and the case-insensitive dedupe used by every path that writes
 * to the memories table (chat tool, learning loop). The category whitelist
 * itself moved to categories.ts in a.56 so the tool catalog and its tests
 * could read it without importing a database; it is re-exported here so
 * every existing import site is unchanged.
 */

export { MEMORY_CATEGORIES };

const CATEGORY_SET = new Set<string>(MEMORY_CATEGORIES);

export function normalizeCategory(raw: unknown): string {
  return CATEGORY_SET.has(String(raw)) ? String(raw) : "general";
}

export function clampImportance(raw: unknown): number {
  return Math.min(5, Math.max(1, Number(raw) || 3));
}

/** Insert a memory unless an identical one (case-insensitive) exists. */
export async function insertMemoryIfNew(opts: {
  content: string;
  category?: unknown;
  importance?: unknown;
  source: string;
  sourceRef?: string;
}): Promise<{ inserted: boolean; id?: number }> {
  const content = opts.content.trim();
  if (!content) return { inserted: false };
  const [dupe] = await db
    .select({ id: memories.id })
    .from(memories)
    .where(sql`lower(${memories.content}) = lower(${content})`)
    .limit(1);
  if (dupe) return { inserted: false, id: dupe.id };
  const [row] = await db
    .insert(memories)
    .values({
      content,
      category: normalizeCategory(opts.category),
      importance: clampImportance(opts.importance),
      source: opts.source,
      sourceRef: opts.sourceRef,
    })
    .returning({ id: memories.id });
  // Synchronous on purpose: serverless kills post-response work, and a
  // failed embed is a silent no-op (backfilled later by the reflect cron).
  await embedRow("memories", row.id, content);
  return { inserted: true, id: row.id };
}
