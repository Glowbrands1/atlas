/**
 * A real Postgres, in-process, for tests.
 *
 * WHY THIS EXISTS. Until now the schema, the queries and the seeds in this repo
 * were unexecuted code. There is no `psql` on the machine this is developed on,
 * no Docker, and nothing listening on 5432 — so a migration could be reviewed
 * and committed without ever having run, and a query could typecheck while
 * being wrong about a column that does not exist. Tests covered the shape of
 * the data and stopped at the database boundary.
 *
 * PGlite is PostgreSQL 18 compiled to WebAssembly. It is not a mock and not a
 * SQLite substitute wearing a Postgres hat: it is the actual engine, so
 * `bigint` really is 64-bit, a check constraint really rejects, a foreign key
 * really cascades, and `sum()` over cents really returns what production will.
 * It needs no server, no daemon and no install beyond an npm dependency.
 *
 * WHAT IT DOES NOT COVER, and you should not pretend otherwise:
 *   - pgvector is not bundled in this PGlite build, so `0004_embeddings.sql` is
 *     skipped. Anything touching embeddings is still unverified here.
 *   - Neon's pooling, connection limits, cold starts and network failure modes
 *     have no analogue. This proves SQL correctness, not production behaviour.
 *   - It is a fresh database per call. Nothing here observes a real migration
 *     running against data that already exists.
 *
 * Usage:
 *
 *     const { db, close } = await testDb();
 *     await db.insert(financeAccounts).values({ ... });
 *     ...
 *     await close();
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as schema from "./schema";

/** Migrations that cannot run here, and the reason. Keep this list honest. */
const UNSUPPORTED: Record<string, string> = {
  "0004_embeddings.sql": "pgvector is not bundled in this PGlite build",
};

const MIGRATIONS_DIR = fileURLToPath(new URL("../../drizzle", import.meta.url));

export type TestDb = {
  db: ReturnType<typeof drizzle<typeof schema>>;
  /** The raw client, for SQL a query builder cannot express. */
  raw: PGlite;
  /** Migrations that were skipped, so a test can assert on the gap rather than inherit it silently. */
  skipped: string[];
  close: () => Promise<void>;
};

export async function testDb(): Promise<TestDb> {
  const raw = await new PGlite();
  const skipped: string[] = [];

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of files) {
    if (UNSUPPORTED[file]) {
      skipped.push(file);
      continue;
    }
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    try {
      await raw.exec(sql);
    } catch (cause) {
      // Fail loudly and name the file. A migration that cannot run is the whole
      // reason this harness exists; swallowing it would restore the old problem.
      throw new Error(
        `migration ${file} failed against PGlite: ${(cause as Error).message}`,
        { cause },
      );
    }
  }

  const db = drizzle(raw, { schema });
  return { db, raw, skipped, close: () => raw.close() };
}

/**
 * Every table the migrations created. Useful for asserting that a migration
 * actually added what its filename claims.
 */
export async function tableNames(raw: PGlite): Promise<string[]> {
  const r = await raw.query<{ table_name: string }>(
    "select table_name from information_schema.tables where table_schema = 'public' order by 1",
  );
  return r.rows.map((row) => row.table_name);
}
