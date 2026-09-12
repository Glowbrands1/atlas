import { db } from "@/db";
import { OWNER_NAME } from "./owner";
import { fmtDay, fmtTime } from "./dates";
import {
  projects,
  projectEntries,
  preferences,
  scheduleEvents,
  scheduledPrompts,
  memories,
  googleAccounts,
} from "@/db/schema";
import {
  calendarKind,
  eventOwnerTag,
  SHARED_CALENDAR_RULE,
  type CalendarKind,
} from "./calendar-owner";
import { and, eq, gte, desc, sql } from "drizzle-orm";
import {
  embeddingsConfigured,
  ensureEmbeddingSchema,
  embed,
  searchMemoriesByVector,
  searchEntriesByVector,
} from "./embeddings";

/**
 * ATLAS's retrieval layer — assembles everything she should know for a turn.
 * v0.8 strategy: structured context (preferences, active projects, upcoming
 * schedule) + HYBRID search over memories and project entries — Postgres
 * full-text search (exact words) merged with pgvector semantic neighbors
 * (meaning), deduped, FTS first. If embeddings are unavailable for any
 * reason, this degrades to pure FTS exactly as in v0.7.
 */

export interface AtlasContext {
  preferences: { category: string; key: string; value: string }[];
  projects: { name: string; status: string; summary: string }[];
  upcomingEvents: {
    title: string;
    startsAt: Date;
    notes: string;
    /** Display name of the calendar it came from ("" = added by hand or by ATLAS). */
    calendar: string;
    /** a.113: own | shared | public - whose calendar this is. See calendar-owner.ts. */
    kind: CalendarKind;
  }[];
  scheduledPrompts: { name: string; cadence: string }[];
  relevantMemories: { content: string; category: string; importance: number }[];
  relevantEntries: { project: string; kind: string; content: string }[];
}

export async function assembleContext(userMessage: string): Promise<AtlasContext> {
  const tsQuery = toTsQuery(userMessage);

  // Semantic arm runs in parallel with everything below; resolves to null
  // when embeddings are unconfigured/unavailable (pure-FTS fallback).
  const queryVecPromise: Promise<number[] | null> =
    embeddingsConfigured() && userMessage.trim()
      ? (async () => {
          if (!(await ensureEmbeddingSchema())) return null;
          const vecs = await embed([userMessage]);
          return vecs?.[0] ?? null;
        })()
      : Promise.resolve(null);

  const [prefs, projs, events, prompts, mems, entries] = await Promise.all([
    db
      .select({
        category: preferences.category,
        key: preferences.key,
        value: preferences.value,
      })
      .from(preferences),

    db
      .select({
        name: projects.name,
        status: projects.status,
        summary: projects.summary,
      })
      .from(projects)
      .where(eq(projects.status, "active")),

    // a.113: the calendar each event came from travels with it now. Until this
    // the brain saw "Work - Fri at 4:00 PM" with nothing to say whether that
    // was the Owner's Work calendar or the one their partner shares with them
    // under the same name - so it read their day out as the Owner's. The connected
    // accounts' addresses identify their own primary calendars when a second
    // account sees them as "shared".
    (async () => {
      const [rows, accts] = await Promise.all([
        db
          .select({
            title: scheduleEvents.title,
            startsAt: scheduleEvents.startsAt,
            notes: scheduleEvents.notes,
            calendar: scheduleEvents.calendar,
            calendarId: scheduleEvents.calendarId,
            accessRole: scheduleEvents.accessRole,
          })
          .from(scheduleEvents)
          .where(gte(scheduleEvents.startsAt, new Date()))
          .orderBy(scheduleEvents.startsAt)
          .limit(14),
        db.select({ email: googleAccounts.email }).from(googleAccounts),
      ]);
      const own = accts.map((a) => a.email.toLowerCase());
      return rows.map((e) => ({
        title: e.title,
        startsAt: e.startsAt,
        notes: e.notes,
        calendar: e.calendar,
        kind: calendarKind(e, own),
      }));
    })(),

    db
      .select({ name: scheduledPrompts.name, cadence: scheduledPrompts.cadence })
      .from(scheduledPrompts)
      .where(eq(scheduledPrompts.enabled, true)),

    // Full-text search over memories, ranked by match relevance first,
    // then importance + recency (relevance first prevents a flood of
    // generic high-importance facts from crowding out the actual topic)
    tsQuery
      ? db
          .select({
            content: memories.content,
            category: memories.category,
            importance: memories.importance,
          })
          .from(memories)
          .where(
            and(
              eq(memories.active, true),
              sql`to_tsvector('english', ${memories.content}) @@ to_tsquery('english', ${tsQuery})`
            )
          )
          .orderBy(
            desc(
              sql`ts_rank(to_tsvector('english', ${memories.content}), to_tsquery('english', ${tsQuery}))`
            ),
            desc(memories.importance),
            desc(memories.updatedAt)
          )
          .limit(12)
      : Promise.resolve([]),

    tsQuery
      ? db
          .select({
            project: projects.name,
            kind: projectEntries.kind,
            content: projectEntries.content,
          })
          .from(projectEntries)
          .innerJoin(projects, eq(projectEntries.projectId, projects.id))
          .where(
            // Archived projects must not reach the prompt. Archiving Acme and
            // Orion removed them from "Active projects" in the stable context,
            // but their ENTRIES kept surfacing here - so ATLAS went on telling
            // the Owner they were "registered but never briefed", quoting the
            // seeded entry almost verbatim. Archiving has to mean archived
            // everywhere, or it is only cosmetic.
            sql`${projects.status} <> 'archived'
                AND to_tsvector('english', ${projectEntries.content}) @@ to_tsquery('english', ${tsQuery})`
          )
          .orderBy(desc(projectEntries.createdAt))
          .limit(8)
      : Promise.resolve([]),
  ]);

  // Merge in semantic neighbors: FTS hits stay first (exact words beat
  // fuzzy meaning), vector hits fill the remaining slots, dedup by content.
  const queryVec = await queryVecPromise;
  let hybridMems = mems;
  let hybridEntries = entries;
  if (queryVec) {
    const [vecMems, vecEntries] = await Promise.all([
      searchMemoriesByVector(queryVec, 8),
      searchEntriesByVector(queryVec, 6),
    ]);
    const seenMem = new Set(mems.map((m) => m.content));
    hybridMems = [
      ...mems,
      ...vecMems.filter((m) => !seenMem.has(m.content)),
    ].slice(0, 12);
    const seenEntry = new Set(entries.map((e) => e.content));
    hybridEntries = [
      ...entries,
      ...vecEntries.filter((e) => !seenEntry.has(e.content)),
    ].slice(0, 8);
  }

  // Always include high-importance memories even without a keyword match.
  //
  // a.54: this had LIMIT 10 and no ORDER BY. Which ten of the Owner's most
  // important memories reached the prompt was left to whatever order Postgres
  // felt like returning - so the answer could change between two identical
  // questions, for no reason anyone could see, and it silently got worse as
  // the memory count grew. Most important first, newest as the tiebreak.
  const coreMemories = await db
    .select({
      content: memories.content,
      category: memories.category,
      importance: memories.importance,
    })
    .from(memories)
    .where(and(eq(memories.active, true), gte(memories.importance, 5)))
    .orderBy(desc(memories.importance), desc(memories.createdAt))
    .limit(10);

  const seen = new Set(hybridMems.map((m) => m.content));
  const mergedMems = [
    ...hybridMems,
    ...coreMemories.filter((m) => !seen.has(m.content)),
  ];

  return {
    preferences: prefs,
    projects: projs,
    upcomingEvents: events,
    scheduledPrompts: prompts,
    relevantMemories: mergedMems,
    relevantEntries: hybridEntries,
  };
}

/** Build a safe OR ts_query from the user's message (drops stopwords/short tokens). */
const STOPWORDS = new Set([
  "the", "and", "you", "your", "are", "was", "were", "have", "has", "had",
  "what", "which", "who", "how", "when", "where", "why", "did", "does", "can",
  "could", "would", "should", "tell", "know", "about", "one", "thing", "things",
  "now", "again", "please", "just", "that", "this", "with", "for", "not", "but",
]);
/**
 * Exported for test since a.74. This function is the gatekeeper for the FTS
 * arm of retrieval: what it drops never reaches the search at all, and what
 * it keeps is interpolated into a to_tsquery() call - both failure modes are
 * silent, which is the class this harness exists for.
 */
export function toTsQuery(text: string): string | null {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t))
    .slice(0, 24);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `${t}:*`).join(" | ");
}

/**
 * a.40 - the context is split by STABILITY, not by topic.
 *
 * Preferences, projects, schedule and standing prompts are the same no matter
 * what the Owner just said, so they belong inside the cached prefix. The two
 * "relevant" blocks are retrieved FOR this message and change every turn - if
 * they sit in the system prompt they invalidate the cache for everything
 * behind them, which is how 68% of ATLAS's input tokens ended up arriving
 * uncached at full price.
 */
export function renderStableContext(ctx: AtlasContext): string {
  const parts: string[] = [];

  if (ctx.preferences.length) {
    parts.push(
      `## ${OWNER_NAME}'s preferences\n` +
        ctx.preferences.map((p) => `- [${p.category}] ${p.key}: ${p.value}`).join("\n")
    );
  }
  if (ctx.projects.length) {
    parts.push(
      "## Active projects\n" +
        ctx.projects.map((p) => `- ${p.name} (${p.status}): ${p.summary}`).join("\n")
    );
  }
  if (ctx.upcomingEvents.length) {
    parts.push(
      // a.42: these were raw toISOString() - UTC, with a Z on the end, and
      // nothing anywhere in the prompt saying what zone the Owner lives in. The
      // model converted them correctly most of the time and got it wrong at
      // least once in a single evening, on the one thing that must never be
      // wrong: what time their meeting is. dates.ts has existed for exactly this
      // since the beginning and the brain was the one caller that never used
      // it. Formatting is deterministic, so this block stays byte-stable
      // between turns and keeps its place inside the cached prefix.
      // a.113: shared calendars are tagged, and the rule for them rides along
      // whenever one is present. Still deterministic, still cache-stable.
      `## Upcoming schedule (all times are ${OWNER_NAME}'s local time, America/Chicago)\n` +
        (ctx.upcomingEvents.some((e) => e.kind === "shared")
          ? SHARED_CALENDAR_RULE + "\n"
          : "") +
        ctx.upcomingEvents
          .map(
            (e) =>
              `- ${e.title} - ${fmtDay(e.startsAt)} at ${fmtTime(e.startsAt)}${
                e.notes ? ` (${e.notes})` : ""
              }${eventOwnerTag(e.kind, e.calendar)}`
          )
          .join("\n")
    );
  }
  if (ctx.scheduledPrompts.length) {
    parts.push(
      "## Standing scheduled prompts\n" +
        ctx.scheduledPrompts.map((s) => `- ${s.name} (${s.cadence})`).join("\n")
    );
  }

  return parts.join("\n\n");
}

/**
 * The half retrieved for THIS message. It rides on the newest user turn, never
 * in the system prompt - see atlas.ts and agents-bridge.ts.
 */
export function renderRelevantContext(ctx: AtlasContext): string {
  const parts: string[] = [];

  if (ctx.relevantMemories.length) {
    parts.push(
      "## Relevant memories\n" +
        ctx.relevantMemories.map((m) => `- [${m.category}] ${m.content}`).join("\n")
    );
  }
  if (ctx.relevantEntries.length) {
    parts.push(
      "## Relevant project notes\n" +
        ctx.relevantEntries
          .map((e) => `- [${e.project} / ${e.kind}] ${e.content}`)
          .join("\n")
    );
  }

  return parts.join("\n\n");
}

/** Both halves in the original order, for callers that just want one string. */
export function renderContext(ctx: AtlasContext): string {
  return (
    [renderStableContext(ctx), renderRelevantContext(ctx)]
      .filter(Boolean)
      .join("\n\n") || "(No stored context yet.)"
  );
}
