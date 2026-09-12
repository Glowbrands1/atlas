// Inspect — and if necessary undo — what a memory consolidation pass did.
//
//   node scripts/undo-consolidation.mjs                  # what happened today (read-only)
//   node scripts/undo-consolidation.mjs --since 2026-09-05
//   node scripts/undo-consolidation.mjs --since 2026-09-05 --restore
//
// WHY THIS EXISTS. s08 widened the duplicate net, and the first pass after
// that change is unusually large: measured against the live database, the
// nightly job goes from being handed 4 candidate rows to 172. The prompt is
// conservative and the model adjudicates every pair, but "conservative" is
// not "correct", and a memory Owner wanted is worth more than a duplicate they
// did not.
//
// The reason an undo is even possible: consolidation NEVER deletes. It sets
// active = false and inserts a merged row with source = 'consolidation' whose
// source_ref lists the ids it replaced. So the previous state is still on
// disk and this script can put it back.
//
// --restore reactivates everything deactivated since the given date and
// retires the merged rows written since then. It is deliberately blunt: if
// Owner deactivated something by hand that day it comes back too, which is
// the safe direction to be wrong in.
import postgres from "postgres";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const restore = args.includes("--restore");
const sinceArg = args[args.indexOf("--since") + 1];
const since =
  args.includes("--since") && /^\d{4}-\d{2}-\d{2}$/.test(sinceArg ?? "")
    ? sinceArg
    : new Date().toISOString().slice(0, 10);

const env = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
const m = env.match(/^DATABASE_URL=["']?([^"'\r\n]+)/m);
if (!m) throw new Error("DATABASE_URL not found in .env.local");
const sql = postgres(m[1], { ssl: "require", connect_timeout: 20 });

const short = (s, n = 84) => (s.length > n ? s.slice(0, n) + "…" : s);

try {
  const deactivated = await sql`
    SELECT id, category, to_char(updated_at,'YYYY-MM-DD HH24:MI') AS at, content
    FROM memories
    WHERE active = false AND updated_at >= ${since}::date
    ORDER BY updated_at, id`;

  const created = await sql`
    SELECT id, category, source_ref, to_char(created_at,'YYYY-MM-DD HH24:MI') AS at, content
    FROM memories
    WHERE source = 'consolidation' AND created_at >= ${since}::date AND active = true
    ORDER BY created_at, id`;

  const [{ n: active }] =
    await sql`SELECT count(*)::int AS n FROM memories WHERE active = true`;

  console.log(`Since ${since}:`);
  console.log(`  deactivated : ${deactivated.length}`);
  console.log(`  merged rows written : ${created.length}`);
  console.log(`  active memories now : ${active}`);

  if (created.length) {
    console.log("\nMerged rows it wrote (each replaces the ids in brackets):");
    for (const r of created)
      console.log(`  #${r.id} [${r.source_ref ?? "?"}]  ${short(r.content)}`);
  }
  if (deactivated.length) {
    console.log("\nRetired:");
    for (const r of deactivated) console.log(`  #${r.id} (${r.at})  ${short(r.content)}`);
  }

  if (!restore) {
    console.log("\nRead-only. Add --restore to put every one of those back.");
  } else if (!deactivated.length && !created.length) {
    console.log("\nNothing to restore.");
  } else {
    const back = await sql`
      UPDATE memories SET active = true, updated_at = now()
      WHERE active = false AND updated_at >= ${since}::date
      RETURNING id`;
    const retired = await sql`
      UPDATE memories SET active = false, updated_at = now()
      WHERE source = 'consolidation' AND created_at >= ${since}::date AND active = true
      RETURNING id`;
    const [{ n: after }] =
      await sql`SELECT count(*)::int AS n FROM memories WHERE active = true`;
    console.log(`\nRESTORED. ${back.length} memories reactivated, ${retired.length} merged rows retired.`);
    console.log(`Active memories: ${active} -> ${after}`);
    console.log("Nothing was deleted at any point; this only moved the active flag.");
  }
} finally {
  await sql.end();
}
