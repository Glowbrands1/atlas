/**
 * Independent check that the database is actually usable: lists tables, counts
 * seeded rows, and confirms the pgvector extension and embedding columns exist.
 *
 *   npx tsx scripts/verify-db.ts
 */
import postgres from "postgres";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const sql = postgres(url, { max: 1 });
  try {
    const tables = await sql<{ tablename: string }[]>`
      select tablename from pg_tables where schemaname = 'public' order by tablename`;
    console.log(`tables (${tables.length}): ${tables.map((t) => t.tablename).join(", ")}`);

    const ext = await sql<{ extversion: string }[]>`
      select extversion from pg_extension where extname = 'vector'`;
    console.log(`pgvector: ${ext.length ? "v" + ext[0].extversion : "MISSING"}`);

    const cols = await sql<{ table_name: string; column_name: string }[]>`
      select table_name, column_name from information_schema.columns
      where column_name = 'embedding' order by table_name`;
    console.log(`embedding columns: ${cols.map((c) => c.table_name).join(", ") || "MISSING"}`);

    for (const t of ["projects", "preferences", "memories", "project_entries"]) {
      const [{ count }] = await sql<{ count: string }[]>`
        select count(*)::text as count from ${sql(t)}`;
      console.log(`  ${t}: ${count} rows`);
    }

    const projects = await sql<{ name: string }[]>`select name from projects order by name`;
    console.log(`project names: ${projects.map((p) => p.name).join(", ")}`);
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
