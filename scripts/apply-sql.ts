/**
 * Apply one SQL file to DATABASE_URL. Used for the hand-applied migrations —
 * 0004_embeddings.sql needs CREATE EXTENSION vector, and drizzle-kit push only
 * covers what schema.ts declares.
 *
 *   npx tsx scripts/apply-sql.ts drizzle/0004_embeddings.sql
 *
 * Wrapped in an async main() rather than using top-level await: this project
 * has no "type": "module", so tsx emits CJS and top-level await is a hard error.
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error("usage: tsx scripts/apply-sql.ts <file.sql>");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");

  const sql = postgres(url, { max: 1 });
  try {
    await sql.unsafe(readFileSync(file, "utf8"));
    console.log(`applied ${file}`);
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
