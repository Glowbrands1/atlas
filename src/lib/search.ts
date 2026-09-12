import { db, conversations, messages, memories } from "@/db";
import { and, desc, eq, sql } from "drizzle-orm";

/**
 * a.86 - search everything (the Owner's ask #1).
 *
 * There was no user-facing search at all: months of conversations and 1,068
 * memories, reachable only by scrolling. One query, two tables, newest
 * first, with the matching fragment highlighted by Postgres itself
 * (ts_headline) rather than re-implemented in JavaScript.
 *
 * The query builder is pure and exported so its two silent failure modes
 * are pinned: a query that produces no tokens must search nothing (not
 * everything), and a token must never reach to_tsquery unescaped.
 */

export interface SearchQuery {
  /** the to_tsquery expression, or null when nothing searchable was typed */
  ts: string | null;
  /** lower-cased tokens for an ILIKE fallback on very short queries */
  tokens: string[];
}

export function buildSearchQuery(raw: string): SearchQuery {
  const tokens = raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1)
    .slice(0, 12);
  if (!tokens.length) return { ts: null, tokens: [] };
  // Prefix match on every token, ANDed: "dent tue" finds "dentist Tuesday".
  // Tokens are already [a-z0-9] only, so nothing here can break the query.
  return { ts: tokens.map((t) => `${t}:*`).join(" & "), tokens };
}

export interface MessageHit {
  id: number;
  conversationId: number;
  title: string;
  kind: string;
  role: string;
  snippet: string;
  at: Date;
}

export interface MemoryHit {
  id: number;
  content: string;
  category: string;
  importance: number;
  at: Date;
}

export interface SearchResult {
  messages: MessageHit[];
  memories: MemoryHit[];
  /** the query actually run, for the UI to echo */
  ts: string | null;
}

const EMPTY: SearchResult = { messages: [], memories: [], ts: null };

/** Session-gated by proxy.ts; the route is a thin shell over this. */
export async function searchEverything(raw: string, limit = 20): Promise<SearchResult> {
  const q = buildSearchQuery(raw);
  if (!q.ts) return EMPTY;
  const cap = Math.max(1, Math.min(50, limit));

  const [msgs, mems] = await Promise.all([
    db
      .select({
        id: messages.id,
        conversationId: messages.conversationId,
        title: conversations.title,
        kind: conversations.kind,
        role: messages.role,
        snippet: sql<string>`ts_headline('english', ${messages.content}, to_tsquery('english', ${q.ts}), 'MaxWords=24, MinWords=12, StartSel=«, StopSel=», MaxFragments=1')`,
        at: messages.createdAt,
      })
      .from(messages)
      .innerJoin(conversations, eq(messages.conversationId, conversations.id))
      .where(
        and(
          eq(conversations.isTemporary, false),
          sql`to_tsvector('english', ${messages.content}) @@ to_tsquery('english', ${q.ts})`
        )
      )
      .orderBy(desc(messages.createdAt))
      .limit(cap),
    db
      .select({
        id: memories.id,
        content: memories.content,
        category: memories.category,
        importance: memories.importance,
        at: memories.updatedAt,
      })
      .from(memories)
      .where(
        and(
          eq(memories.active, true),
          sql`to_tsvector('english', ${memories.content}) @@ to_tsquery('english', ${q.ts})`
        )
      )
      .orderBy(desc(memories.importance), desc(memories.updatedAt))
      .limit(cap),
  ]);

  return { messages: msgs, memories: mems, ts: q.ts };
}
