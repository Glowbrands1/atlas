import { db } from "@/db";
import { sql } from "drizzle-orm";

/**
 * The priorities / to-do list (Today tab).
 *
 * A deliberately tiny store: a line of text, whether it's done, and when it
 * was added. Add, check off, delete — nothing more, because that is exactly
 * what the Owner asked for and every extra field is a thing that can rot.
 *
 * Self-bootstrapping, the same pattern as helper.ts and the embeddings layer:
 * the table is created at runtime with idempotent DDL (memoized per process),
 * so the file-upload deploy needs no migration step and no manual SQL against
 * Neon. Raw SQL for the same reason those two use it — no schema.ts change, so
 * every existing drizzle query stays byte-identical.
 *
 * The list is the Owner's own data, like their memories. ATLAS may add to it and
 * read it freely; CHECKING OFF or DELETING an item is held from autonomous
 * runs (see AUTONOMOUS_HELD_TOOLS) so an automation can help build the list
 * but never quietly clear it.
 */

export interface Todo {
  id: number;
  text: string;
  done: boolean;
  createdAt: string;
  doneAt: string | null;
}

let ready = false;
async function ensureTable(): Promise<void> {
  if (ready) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS todos (
      id serial PRIMARY KEY,
      text text NOT NULL,
      done boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      done_at timestamptz
    )
  `);
  ready = true;
}

/** The longest a single item may be — a to-do, not an essay. */
export const MAX_TODO_LEN = 500;

interface Row {
  id: number;
  text: string;
  done: boolean;
  created_at: string | Date;
  done_at: string | Date | null;
}
const toIso = (v: string | Date | null): string | null =>
  v == null ? null : (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
const shape = (r: Row): Todo => ({
  id: r.id,
  text: r.text,
  done: r.done,
  createdAt: toIso(r.created_at) ?? "",
  doneAt: toIso(r.done_at),
});

/** Open items first, then newest first within each group. */
export async function listTodos(): Promise<Todo[]> {
  await ensureTable();
  const rows = (await db.execute(sql`
    SELECT id, text, done, created_at, done_at
    FROM todos
    ORDER BY done ASC, created_at DESC
  `)) as unknown as Row[];
  return Array.from(rows).map(shape);
}

/**
 * Strip C0 control characters (incl. the NUL byte 0x00 and DEL). Postgres
 * `text` cannot store 0x00 — an unstripped NUL crashes the insert with a 500.
 * A to-do is one line, so removing all control chars is safe.
 */
export function cleanTodoText(text: string): string {
  // Drop code points 0-31 (C0 controls incl. the NUL byte) and 127 (DEL) by
  // filtering, so no control character ever appears literally in this source.
  const stripped = Array.from(text)
    .filter((ch) => {
      const n = ch.codePointAt(0) ?? 0;
      return n > 31 && n !== 127;
    })
    .join("");
  return stripped.trim().slice(0, MAX_TODO_LEN);
}

/** Add an item. Empty or whitespace-only text is refused by the caller. */
export async function addTodo(text: string): Promise<Todo> {
  await ensureTable();
  const clean = cleanTodoText(text);
  const rows = (await db.execute(sql`
    INSERT INTO todos (text) VALUES (${clean})
    RETURNING id, text, done, created_at, done_at
  `)) as unknown as Row[];
  return shape(Array.from(rows)[0]);
}

/** Check or un-check an item. Stamps done_at so "cleared today" is answerable. */
export async function setTodoDone(id: number, done: boolean): Promise<boolean> {
  await ensureTable();
  const rows = (await db.execute(sql`
    UPDATE todos
    SET done = ${done}, done_at = ${done ? sql`now()` : sql`NULL`}
    WHERE id = ${id}
    RETURNING id
  `)) as unknown as { id: number }[];
  return Array.from(rows).length > 0;
}

/** Remove one item for good. */
export async function deleteTodo(id: number): Promise<boolean> {
  await ensureTable();
  const rows = (await db.execute(sql`
    DELETE FROM todos WHERE id = ${id} RETURNING id
  `)) as unknown as { id: number }[];
  return Array.from(rows).length > 0;
}

/** Clear every checked-off item at once. Returns how many went. */
export async function clearDoneTodos(): Promise<number> {
  await ensureTable();
  const rows = (await db.execute(sql`
    DELETE FROM todos WHERE done = true RETURNING id
  `)) as unknown as { id: number }[];
  return Array.from(rows).length;
}
