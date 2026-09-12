import { db, messages, memories } from "@/db";
import { findDuplicateCandidates } from "./memdupe";
import { OWNER_NAME } from "./owner";
import { getProvider } from "./providers";
import { eq, desc, inArray } from "drizzle-orm";
import { clampImportance, insertMemoryIfNew, normalizeCategory } from "./memory";

/**
 * ATLAS's learning loop — she extracts durable knowledge from conversations
 * on her own, so she gets better at the Owner's operations without being told.
 *
 * After each turn (and in bulk via /api/reflect), the recent messages of a
 * conversation are handed to the active brain with an extraction prompt.
 * New facts land in the `memories` table with source="conversation".
 * Duplicates (same content, case-insensitive) are skipped.
 */

const EXTRACTION_SYSTEM = `You are the memory-formation module of ATLAS, ${OWNER_NAME}'s personal AI. Read the conversation excerpt and extract durable facts worth remembering long-term: ${OWNER_NAME}'s preferences, beliefs, decisions, projects, people, schedule patterns, and operational habits.

Rules:
- Only durable knowledge ABOUT THE OWNER: their preferences, decisions, people, commitments and working habits. Skip small talk and one-off logistics.
- NEVER save facts about ATLAS herself or this application: her source code, her repository, her routes or pages, the wording of a heading or footer, her own scheduled prompts, how the morning brief is structured, what models she runs on. That is architecture, it is already written down where it belongs, and it is the single largest source of duplicate memories in this system.
- A restatement is a duplicate. If a fact is already remembered in ANY wording, skip it - do not save a sharper version of something you already hold.
- Most excerpts should yield NOTHING. Returning [] is the normal, correct answer.
- Each fact must be a single, self-contained sentence (no pronouns without referents).
- category is one of: general | person | project | preference | schedule | operation
- importance is 1–5 (5 = core identity/operations, 1 = minor color)
- Respond with ONLY a JSON array, no prose, no code fences:
[{"content":"...","category":"...","importance":3}]
- If nothing is worth remembering, respond with []`;

/**
 * a.30 - THE VOICE SWITCH, and the only one.
 *
 * Voice conversations are stored from a.30 onward, but they are held out
 * of the evolve pass until the extraction prompt (id 4) stops over-saving.
 * The 8/18 deep check found 15 duplicate clusters in 871 memories, largest
 * 9 copies; speech is looser and more repetitive than typing, so feeding it
 * to an extractor that already over-saves would make that materially worse.
 *
 * Tighten the prompt, re-run the scanner in Settings -> Knowledge, confirm
 * the clusters drop, THEN flip this to true. Nothing else needs to change:
 * this constant is read in exactly one place, /api/reflect.
 *
 * FLIPPED 2026-08-18 (a.31), on evidence rather than hope:
 *  - prompt id 4 and EXTRACTION_SYSTEM both now ban facts about ATLAS
 *    herself, which were the largest clusters in the database
 *  - consolidation was found to have never worked at all and was fixed;
 *    its first successful run merged 58 duplicate rows into 10
 *  - the deep check went from 15 duplicate clusters (a capped count) to 2,
 *    and the memory gate now reports no findings
 * If duplicates climb again, this is the first thing to turn back off.
 */
export const LEARN_FROM_VOICE: boolean = true;

export interface ExtractionResult {
  scanned: number;
  added: number;
  skipped: number;
}

/**
 * a.85: the per-turn pass reads the last 6 messages, not 12. It runs after
 * EVERY exchange, so each message was being scanned six times over at the
 * answering model's price; three exchanges is enough context to resolve a
 * pronoun, and the nightly /api/reflect pass still reads the wider window.
 */
export const TURN_EXTRACT_WINDOW = 6;
export const BULK_EXTRACT_WINDOW = 12;

export async function extractMemories(
  conversationId: number,
  window: number = BULK_EXTRACT_WINDOW
): Promise<ExtractionResult> {
  const provider = getProvider();
  if (provider.id === "stub") return { scanned: 0, added: 0, skipped: 0 };

  const recent = await db
    .select({ role: messages.role, content: messages.content })
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(desc(messages.createdAt))
    .limit(window);

  if (recent.length === 0) return { scanned: 0, added: 0, skipped: 0 };

  const transcript = recent
    .reverse()
    .map((m) => `${m.role === "user" ? OWNER_NAME : "ATLAS"}: ${m.content}`)
    .join("\n\n");

  const { content } = await provider.chat(
    EXTRACTION_SYSTEM,
    [{ role: "user", content: `Conversation excerpt:\n\n${transcript}` }],
    { tier: "fast", maxTokens: 1024 }
  );

  const parsed = parseFacts(content);
  let added = 0;
  let skipped = 0;

  for (const fact of parsed) {
    const res = await insertMemoryIfNew({
      content: fact.content,
      category: fact.category,
      importance: fact.importance,
      source: "conversation",
      sourceRef: String(conversationId),
    });
    if (res.inserted) added++;
    else skipped++;
  }

  return { scanned: parsed.length, added, skipped };
}

/* ── Consolidation — dedupe & merge the whole active memory set ──────
   Runs from /api/reflect. One conservative model pass proposes:
   - deactivate: exact/near duplicates and superseded facts
   - merged: groups of overlapping facts replaced by one clean fact
   A safety valve skips the whole pass if it tries to touch too much. */

const CONSOLIDATION_SYSTEM = `You are the memory-consolidation module of ATLAS, ${OWNER_NAME}'s personal AI. You receive ATLAS's full active memory list, one memory per line, formatted "id|category|importance|content".

Each line is "id|updated|category|importance|content", where updated is the date that version was last written.

Propose a conservative cleanup:
1. deactivate: ids that are exact or near-exact duplicates of another kept memory, or clearly superseded by a newer fact (keep the best-phrased/most complete copy).
2. merged: small groups of overlapping/fragmented memories that should be replaced by ONE clean combined fact. List the source ids; they will be deactivated.

CONTRADICTIONS ARE THE POINT. Two memories can restate one fact in different words, and they can also DISAGREE about it - an old instruction and the correction that replaced it, an old spelling of a name and the one they corrected it to. Holding both is worse than holding neither, because retrieval will surface whichever it reaches first and ATLAS will act on a rule they have already overruled. When two memories cannot both be true of the same subject, the LATER date wins: deactivate the older one, or merge the pair into one line that states only the current version. Never write a merged memory that preserves both sides ("they asked for X, then later for Y") - that is the contradiction with extra steps.

Rules:
- BE CONSERVATIVE about unrelated facts. When two memories are about different things, keep both. Never merge unrelated facts.
- Being conservative does NOT mean keeping both halves of a contradiction. Resolve it in favour of the newer one.
- Never touch memories that are the only record of a fact.
- Merged content must be a single self-contained sentence (or two), no pronouns without referents.
- category one of: general | person | project | preference | schedule | operation. importance 1-5 (use the max of the sources).
- Respond with ONLY JSON, no prose, no code fences:
{"deactivate":[12,34],"merged":[{"content":"...","category":"...","importance":4,"sources":[56,78]}]}
- If nothing should change: {"deactivate":[],"merged":[]}`;

export interface ConsolidationResult {
  scanned: number;
  deactivated: number;
  merged: number;
  skipped: boolean;
  reason?: string;
}

export async function consolidateMemories(): Promise<ConsolidationResult> {
  const provider = getProvider();
  if (provider.id === "stub")
    return { scanned: 0, deactivated: 0, merged: 0, skipped: true, reason: "stub mode" };

  // a.31 - target the duplicates instead of the whole set.
  //
  // This pass used to send EVERY active memory in one prompt and ask for a
  // plan covering all of them, against an 8192-token output budget. At 900+
  // memories that answer cannot fit: it came back truncated, failed to
  // parse, and returned skipped:"unparseable". So a consolidation pass ran
  // daily for weeks while the duplicate count went UP, and every report of
  // it said the pass had run. A job that cannot succeed should not be
  // reporting that it ran.
  //
  // s08 - the net is cast twice now, in lib/memdupe.ts: once on the shared
  // opening line (the a.31 query, unchanged, which catches a literal
  // double-save) and once on MEANING, via the pgvector embeddings the app
  // already keeps for recall. The prefix net alone could not see three
  // differently-worded facts about one thing, so it never proposed merging
  // them, and every nightly report still said the pass had run. See
  // memdupe.ts for the full account.
  const all = await findDuplicateCandidates();

  // Was < 4. The semantic net changes what a small result MEANS: two rows
  // that are close in meaning are a contradiction pair - "mention a contact's
  // calendar when relevant" and "exclude it entirely" - and that is exactly
  // the case worth resolving. Under the old floor a two-row conflict was
  // dismissed as "no duplicate clusters" and both sides stayed on file.
  if (all.length < 2)
    return { scanned: all.length, deactivated: 0, merged: 0, skipped: true, reason: "no duplicate clusters" };

  // The date is in the listing because superseding is a judgement about
  // WHICH version is current, and the model cannot make it from the text
  // alone. Ids are not chronological once a merged row has been inserted.
  const listing = all
    .map((m) => `${m.id}|${m.updated}|${m.category}|${m.importance}|${m.content.replace(/\n/g, " ")}`)
    .join("\n");

  const { content } = await provider.chat(
    CONSOLIDATION_SYSTEM,
    [{ role: "user", content: listing }],
    { maxTokens: 8192, tier: "fast" }
  );

  const match = content.match(/\{[\s\S]*\}/);
  if (!match)
    return { scanned: all.length, deactivated: 0, merged: 0, skipped: true, reason: "unparseable" };

  let plan: { deactivate?: unknown; merged?: unknown };
  try {
    plan = JSON.parse(match[0]);
  } catch {
    return { scanned: all.length, deactivated: 0, merged: 0, skipped: true, reason: "bad JSON" };
  }

  const validIds = new Set(all.map((m) => m.id));
  const deactivate = (Array.isArray(plan.deactivate) ? plan.deactivate : [])
    .map(Number)
    .filter((n) => validIds.has(n));

  interface MergeGroup {
    content: string;
    category: string;
    importance: number;
    sources: number[];
  }
  const merged: MergeGroup[] = (Array.isArray(plan.merged) ? plan.merged : [])
    .filter(
      (g): g is Record<string, unknown> =>
        typeof g === "object" &&
        g !== null &&
        typeof (g as Record<string, unknown>).content === "string" &&
        Array.isArray((g as Record<string, unknown>).sources)
    )
    .map((g) => ({
      content: String(g.content).trim(),
      category: normalizeCategory(g.category),
      importance: clampImportance(g.importance),
      sources: (g.sources as unknown[]).map(Number).filter((n) => validIds.has(n)),
    }))
    .filter((g) => g.content.length > 0 && g.content.length < 600 && g.sources.length >= 2);

  const touched = new Set<number>([...deactivate, ...merged.flatMap((g) => g.sources)]);

  // a.31 - safety valve, recalibrated for the narrowed remit.
  //
  // The old rule refused any plan touching more than 35% of the set. That
  // was right when the set was EVERY memory, where touching a third would
  // be alarming. This pass is now handed a set chosen precisely because
  // every row in it shares an opening line with another row, so a plan
  // touching most of it is the correct answer - and 35% made the job
  // impossible. The first real run under the new query came back
  // "plan touched 54/72 - too aggressive" and changed nothing.
  //
  // What still matters is that information is not destroyed: something has
  // to survive, and a plan that only deletes is not consolidation.
  const keeping = all.length - touched.size;
  if (keeping < 1)
    return {
      scanned: all.length,
      deactivated: 0,
      merged: 0,
      skipped: true,
      reason: `plan touched all ${all.length} rows, leaving nothing`,
    };
  if (merged.length === 0 && deactivate.length > Math.ceil(all.length * 0.6))
    return {
      scanned: all.length,
      deactivated: 0,
      merged: 0,
      skipped: true,
      reason: `plan deleted ${deactivate.length}/${all.length} and consolidated none`,
    };

  for (const g of merged) {
    await db.insert(memories).values({
      content: g.content,
      category: g.category,
      importance: g.importance,
      source: "consolidation",
      sourceRef: g.sources.join(","),
    });
  }
  if (touched.size > 0) {
    await db
      .update(memories)
      .set({ active: false, updatedAt: new Date() })
      .where(inArray(memories.id, [...touched]));
  }

  return {
    scanned: all.length,
    deactivated: touched.size,
    merged: merged.length,
    skipped: false,
  };
}

interface Fact {
  content: string;
  category: string;
  importance: number;
}

export function parseFacts(raw: string): Fact[] {
  // Tolerate models that wrap JSON in code fences or prose.
  const match = raw.match(/\[[\s\S]*\]/);
  if (!match) return [];
  try {
    const arr = JSON.parse(match[0]);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter(
        (f): f is Record<string, unknown> =>
          typeof f === "object" && f !== null && typeof (f as Record<string, unknown>).content === "string"
      )
      .map((f) => ({
        content: (f.content as string).trim(),
        category: normalizeCategory(f.category),
        importance: clampImportance(f.importance),
      }))
      .filter((f) => f.content.length > 0 && f.content.length < 600);
  } catch {
    return [];
  }
}
