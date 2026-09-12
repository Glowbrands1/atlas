import { db } from "@/db";
import { sql } from "drizzle-orm";

/**
 * Embeddings layer (v0.8) — semantic retrieval over memories and project
 * entries, running ALONGSIDE the existing Postgres FTS, never replacing it.
 *
 * Design constraints, in order:
 * - Zero hard dependency: no OPENAI_API_KEY, no pgvector, or any API
 *   hiccup → every function degrades to a silent no-op and FTS carries
 *   the turn exactly as in v0.7.
 * - Self-bootstrapping schema: the pgvector extension, columns, and HNSW
 *   indexes are created at runtime (idempotent DDL, memoized per process)
 *   so prod needs no manual migration step. drizzle/0004_embeddings.sql
 *   mirrors this DDL for the schema history.
 * - Raw SQL only for the embedding column, so every pre-existing drizzle
 *   query stays byte-identical whether or not the column exists yet.
 *
 * Model: OpenAI text-embedding-3-small (1536 dims) via the same
 * OPENAI_API_KEY that powers the council seat. Override with
 * EMBEDDING_MODEL if ever needed (must keep 1536 dims).
 */

const MODEL = process.env.EMBEDDING_MODEL ?? "text-embedding-3-small";
/** Cosine distance cutoff — hits farther than this are noise, not recall. */
const MAX_DISTANCE = 0.72;

export function embeddingsConfigured(): boolean {
  return !!process.env.OPENAI_API_KEY;
}

// ── Schema bootstrap (memoized; retries on next call after a failure) ──
let schemaReady: Promise<boolean> | null = null;

export function ensureEmbeddingSchema(): Promise<boolean> {
  if (!schemaReady) {
    schemaReady = (async () => {
      try {
        await db.execute(sql`CREATE EXTENSION IF NOT EXISTS vector`);
        await db.execute(
          sql`ALTER TABLE memories ADD COLUMN IF NOT EXISTS embedding vector(1536)`
        );
        await db.execute(
          sql`ALTER TABLE project_entries ADD COLUMN IF NOT EXISTS embedding vector(1536)`
        );
        await db.execute(
          sql`CREATE INDEX IF NOT EXISTS memories_embedding_idx ON memories USING hnsw (embedding vector_cosine_ops)`
        );
        await db.execute(
          sql`CREATE INDEX IF NOT EXISTS entries_embedding_idx ON project_entries USING hnsw (embedding vector_cosine_ops)`
        );
        return true;
      } catch (err) {
        console.error("embeddings: schema bootstrap failed", err);
        schemaReady = null; // allow a retry on the next call
        return false;
      }
    })();
  }
  return schemaReady;
}

// ── OpenAI embedding client ────────────────────────────────────────────
export async function embed(texts: string[]): Promise<number[][] | null> {
  const key = process.env.OPENAI_API_KEY;
  if (!key || texts.length === 0) return null;
  try {
    const res = await fetch("https://api.openai.com/v1/embeddings", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: MODEL,
        input: texts.map((t) => t.slice(0, 8000)),
      }),
    });
    if (!res.ok) {
      throw new Error(
        `OpenAI embeddings ${res.status}: ${(await res.text()).slice(0, 200)}`
      );
    }
    const data = (await res.json()) as {
      data: { index: number; embedding: number[] }[];
    };
    return data.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
  } catch (err) {
    console.error("embeddings: embed call failed", err);
    return null;
  }
}

function vecLiteral(vec: number[]): string {
  return `[${vec.join(",")}]`;
}

// ── Write path: embed one row (used by every memory/entry insert) ──────
export async function embedRow(
  table: "memories" | "project_entries",
  id: number,
  text: string
): Promise<void> {
  try {
    if (!embeddingsConfigured()) return;
    if (!(await ensureEmbeddingSchema())) return;
    const vecs = await embed([text]);
    if (!vecs) return;
    const lit = vecLiteral(vecs[0]);
    if (table === "memories") {
      await db.execute(
        sql`UPDATE memories SET embedding = ${lit}::vector WHERE id = ${id}`
      );
    } else {
      await db.execute(
        sql`UPDATE project_entries SET embedding = ${lit}::vector WHERE id = ${id}`
      );
    }
  } catch (err) {
    console.error(`embeddings: embedRow ${table}#${id} failed`, err);
  }
}

// ── Read path: semantic neighbors for a turn ───────────────────────────
export interface SemanticMemory {
  content: string;
  category: string;
  importance: number;
}
export interface SemanticEntry {
  project: string;
  kind: string;
  content: string;
}

export async function searchMemoriesByVector(
  queryVec: number[],
  limit = 8
): Promise<SemanticMemory[]> {
  try {
    const lit = vecLiteral(queryVec);
    const rows = (await db.execute(sql`
      SELECT content, category, importance
      FROM memories
      WHERE active = true
        AND embedding IS NOT NULL
        AND embedding <=> ${lit}::vector < ${MAX_DISTANCE}
      ORDER BY embedding <=> ${lit}::vector
      LIMIT ${limit}
    `)) as unknown as SemanticMemory[];
    return Array.from(rows);
  } catch (err) {
    console.error("embeddings: memory vector search failed", err);
    return [];
  }
}

export async function searchEntriesByVector(
  queryVec: number[],
  limit = 6
): Promise<SemanticEntry[]> {
  try {
    const lit = vecLiteral(queryVec);
    const rows = (await db.execute(sql`
      SELECT p.name AS project, e.kind, e.content
      FROM project_entries e
      JOIN projects p ON p.id = e.project_id
      WHERE e.embedding IS NOT NULL
        AND e.embedding <=> ${lit}::vector < ${MAX_DISTANCE}
      ORDER BY e.embedding <=> ${lit}::vector
      LIMIT ${limit}
    `)) as unknown as SemanticEntry[];
    return Array.from(rows);
  } catch (err) {
    console.error("embeddings: entry vector search failed", err);
    return [];
  }
}

// ── Backfill: embed rows that predate this feature (reflect cron) ──────
export async function backfillEmbeddings(
  batch = 50
): Promise<{ memories: number; entries: number; skipped?: string }> {
  if (!embeddingsConfigured()) return { memories: 0, entries: 0, skipped: "no key" };
  if (!(await ensureEmbeddingSchema()))
    return { memories: 0, entries: 0, skipped: "schema unavailable" };

  let memCount = 0;
  let entryCount = 0;
  try {
    const mems = (await db.execute(sql`
      SELECT id, content FROM memories
      WHERE embedding IS NULL AND active = true
      ORDER BY importance DESC, updated_at DESC
      LIMIT ${batch}
    `)) as unknown as { id: number; content: string }[];
    const memRows = Array.from(mems);
    if (memRows.length) {
      const vecs = await embed(memRows.map((m) => m.content));
      if (vecs) {
        for (let i = 0; i < memRows.length; i++) {
          await db.execute(
            sql`UPDATE memories SET embedding = ${vecLiteral(vecs[i])}::vector WHERE id = ${memRows[i].id}`
          );
          memCount++;
        }
      }
    }

    const entries = (await db.execute(sql`
      SELECT id, content FROM project_entries
      WHERE embedding IS NULL
      ORDER BY created_at DESC
      LIMIT ${batch}
    `)) as unknown as { id: number; content: string }[];
    const entryRows = Array.from(entries);
    if (entryRows.length) {
      const vecs = await embed(entryRows.map((e) => e.content));
      if (vecs) {
        for (let i = 0; i < entryRows.length; i++) {
          await db.execute(
            sql`UPDATE project_entries SET embedding = ${vecLiteral(vecs[i])}::vector WHERE id = ${entryRows[i].id}`
          );
          entryCount++;
        }
      }
    }
  } catch (err) {
    console.error("embeddings: backfill failed", err);
  }
  return { memories: memCount, entries: entryCount };
}
