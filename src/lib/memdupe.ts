/**
 * Finding the memories that say the same thing twice.
 *
 * s08. Owner asked ATLAS what was wrong with her and she answered, among
 * other things: "I'm holding five near-duplicate facts about your name, two
 * of which say you go by a nickname - which you corrected." The nightly
 * consolidation pass had been running successfully and reporting success the
 * whole time. It was not broken. It was looking in one place.
 *
 * THE BUG, EXACTLY. a.31 narrowed the candidate query to rows sharing their
 * first 60 characters:
 *
 *     left(lower(content), 60) IN (SELECT ... GROUP BY 1 HAVING count(*) > 1)
 *
 * That was a real fix for a real problem — the old pass sent every memory in
 * one prompt, overran the output budget, and returned "unparseable" nightly.
 * A shared opening line is a cheap, precise net for the case it was built
 * for: the same sentence saved twice.
 *
 * It cannot catch a restatement. "The Owner's name is Pat", "Pat goes by
 * Patrick" and "The Owner's full name is Pat Smith" are three ways to say one thing
 * and share no opening line at all, so no consolidation pass ever considered
 * them together. The duplicates it could see went down; the duplicates it
 * could not see accumulated, and the report said "consolidated" either way.
 *
 * THE FIX. Two nets, unioned:
 *
 *   A. the prefix net, unchanged — cheap, exact, and still the right tool
 *      for a literal double-save.
 *   B. a MEANING net: memories already carry pgvector embeddings for
 *      semantic recall (embeddings.ts, hnsw + vector_cosine_ops). A
 *      self-join over that index finds pairs that are close in meaning
 *      whatever words they use. This is the net that catches the name
 *      cluster, and it costs no new infrastructure — the index it needs has
 *      been in the database since a.60.
 *
 * WHY 0.25, AND WHY IT IS NOT THE RECALL NUMBER. embeddings.ts uses a
 * cosine cutoff of 0.72 for "relevant to this query". That is deliberately
 * loose, and it should be: surfacing a loosely related memory during recall
 * costs nothing but a line of context. Calling two memories DUPLICATES is a
 * destructive claim - one of them gets deactivated - so reusing 0.72 here
 * would hand the model pairs that merely share a topic and invite it to
 * collapse two real facts into one.
 *
 * 0.25 IS MEASURED, not guessed. Swept against the live database (365 active
 * memories, all embedded) using a cluster known to be one subject - every
 * active memory mentioning one contact and their calendar, 25 rows - and watching the
 * largest connected component, which is the real failure mode: one merge
 * group swallowing unrelated facts.
 *
 *     threshold   pairs   rows   of the known cluster   biggest group
 *       0.15        112    106          22/25                 7
 *       0.20        166    130          22/25                10
 *       0.25        251    172          24/25                20
 *       0.30        411    232          25/25                71
 *       0.35        741    278          25/25               117
 *       0.45       2303    343          25/25               331
 *
 * 0.30 buys the last row of that cluster and triples the biggest group from
 * 20 to 71 - a fifth of the whole memory in one component, which is an
 * invitation to merge things that are not the same fact. By 0.45 a single
 * group is 331 of 365 memories, i.e. "everything is a duplicate of
 * everything". Reading the 0.25-0.35 band by hand confirms the cut point:
 * below it the pairs are overwhelmingly restatements, and inside that band
 * they are already mixed ("Pat is the Owner's parent" paired with "Pat is very
 * confrontational" at 0.2513 - two different facts about one person).
 *
 * So the trade is one missed row against a tripled blast radius, and the
 * missed row is reachable anyway once its neighbours collapse. Raise this
 * only with the sweep in front of you: .preview/dupe-sweep.mjs reproduces
 * the table above, read-only.
 *
 * DEGRADING. No OPENAI_API_KEY means no embeddings, so net B returns
 * nothing and the pass behaves exactly as it did before — the same graceful
 * degradation retrieval.ts already uses for semantic search. It is never an
 * error, and it never blocks net A.
 */
import { db, memories } from "@/db";
import { inArray, sql } from "drizzle-orm";
import { embeddingsConfigured } from "./embeddings";

export interface DupeCandidate {
  id: number;
  content: string;
  category: string;
  importance: number;
  /** ISO day, so the consolidation model can tell which version is newer. */
  updated: string;
}

/** How close two embeddings must be before the pair is worth a look. */
export const DUPE_DISTANCE = 0.25;

/** Never hand the model more than this many rows — the output budget is finite. */
export const DUPE_LIMIT = 200;

/**
 * Net A: rows sharing an opening line. The original query, kept verbatim in
 * behaviour, because it is precise and cheap and still catches the literal
 * double-save.
 */
async function prefixCandidates(): Promise<number[]> {
  const rows = (await db.execute(sql`
    SELECT id
    FROM memories
    WHERE active = true
      AND left(lower(content), 60) IN (
        SELECT left(lower(content), 60)
        FROM memories WHERE active = true
        GROUP BY 1 HAVING count(*) > 1
      )
    LIMIT ${DUPE_LIMIT}
  `)) as unknown as Array<{ id: number }>;
  return Array.from(rows).map((r) => Number(r.id));
}

/**
 * Net B: rows that are close in MEANING to some other row.
 *
 * A self-join with a distance predicate, not a per-row nearest-neighbour
 * loop: one query, and the hnsw index does the work. `a.id < b.id` halves
 * the comparisons and stops a pair being reported as its own mirror image.
 */
async function semanticCandidates(): Promise<number[]> {
  if (!embeddingsConfigured()) return [];
  try {
    const rows = (await db.execute(sql`
      SELECT DISTINCT id FROM (
        SELECT a.id AS id
        FROM memories a
        JOIN memories b
          ON a.id < b.id
         AND b.active = true
         AND b.embedding IS NOT NULL
         AND a.embedding <=> b.embedding < ${DUPE_DISTANCE}::float8
        WHERE a.active = true AND a.embedding IS NOT NULL
        UNION ALL
        SELECT b.id AS id
        FROM memories a
        JOIN memories b
          ON a.id < b.id
         AND b.active = true
         AND b.embedding IS NOT NULL
         AND a.embedding <=> b.embedding < ${DUPE_DISTANCE}::float8
        WHERE a.active = true AND a.embedding IS NOT NULL
      ) pairs
      LIMIT ${DUPE_LIMIT}
    `)) as unknown as Array<{ id: number }>;
    return Array.from(rows).map((r) => Number(r.id));
  } catch (err) {
    // A missing pgvector extension or a column that was never added is not
    // a reason to skip the prefix net as well. Same rule retrieval.ts
    // follows: a semantic failure degrades to lexical, silently.
    console.error("memdupe: semantic net failed", err);
    return [];
  }
}

/**
 * Both nets, hydrated and ordered so that copies of one fact sit next to each
 * other in the listing the model reads.
 */
export async function findDuplicateCandidates(): Promise<DupeCandidate[]> {
  const [prefix, semantic] = await Promise.all([
    prefixCandidates(),
    semanticCandidates(),
  ]);
  const ids = Array.from(new Set([...prefix, ...semantic]))
    .filter((n) => Number.isInteger(n))
    .slice(0, DUPE_LIMIT);
  if (ids.length === 0) return [];

  // The query builder, not raw interpolation: these ids came from our own
  // tables, but the repo keeps interpolated SQL to catalog-read table names
  // and nothing else, and a parameterised IN costs nothing here.
  const rows = await db
    .select({
      id: memories.id,
      content: memories.content,
      category: memories.category,
      importance: memories.importance,
      updatedAt: memories.updatedAt,
    })
    .from(memories)
    .where(inArray(memories.id, ids));

  return rows
    .map((r) => ({
      id: r.id,
      content: r.content,
      category: r.category,
      importance: r.importance,
      updated: r.updatedAt ? new Date(r.updatedAt).toISOString().slice(0, 10) : "",
    }))
    // Ordered so copies of one fact sit next to each other in the listing.
    .sort((a, b) =>
      a.content.toLowerCase() < b.content.toLowerCase()
        ? -1
        : a.content.toLowerCase() > b.content.toLowerCase()
          ? 1
          : a.id - b.id
    );
}
