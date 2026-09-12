#!/usr/bin/env node
/**
 * S25, part one — take a backup that can be checked.
 *
 * Queue item S25 has been the single thing capping this project's rating for
 * three sessions: 1,068 memories and every conversation resting on Neon's
 * defaults, with no dump and no restore ever rehearsed. The reason it stayed
 * open is that it needs a credential no session has.
 *
 * So this is the half that does not need one. Point it at a database and it
 * produces a dump PLUS a manifest — the row count of every table at the
 * moment of the dump, the server version, and the dump's SHA-256. The
 * manifest is what restore-rehearsal.mjs checks the restore against, and it
 * is the difference between "a file exists" and "the file contains what the
 * database contained".
 *
 * No dependencies on purpose: package-lock.json is tracked and a backup
 * script is the last thing that should be able to break a build.
 *
 *   node scripts/backup.mjs --out ./backups
 *   node scripts/backup.mjs --url "postgres://..." --out /tmp
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i].replace(/^--/, ""), process.argv[i + 1]);

const url =
  args.get("url") ||
  process.env.DATABASE_URL_UNPOOLED ||
  process.env.DATABASE_URL ||
  "";
const outDir = args.get("out") || "./backups";
/** --fast skips the per-table content digests on a very large database. */
const fast = process.argv.includes("--fast");

if (!url) die("No database url. Pass --url or set DATABASE_URL_UNPOOLED / DATABASE_URL.");

/**
 * Neon's own docs: "Avoid using pg_dump over a pooled connection string."
 * The pooler terminates long sessions and a dump is the longest session this
 * database will ever see — so a pooled dump can succeed, be short, and be
 * wrong. Refuse it rather than warn, because a warning in a nightly job is a
 * warning nobody reads.
 */
if (/-pooler\./.test(url))
  die(
    "That is Neon's POOLED connection string (the host contains '-pooler').\n" +
      "pg_dump must use the direct one — in Neon's dashboard it is the\n" +
      "connection string with 'Pooled connection' switched OFF, and Vercel\n" +
      "exposes it as DATABASE_URL_UNPOOLED."
  );

function die(msg) {
  console.error("\n  " + msg + "\n");
  process.exit(1);
}

function psql(sql) {
  return execFileSync("psql", [url, "-tAq", "-c", sql], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

let serverVersion;
try {
  serverVersion = psql("show server_version");
} catch (err) {
  die("Could not reach the database.\n  " + String(err.stderr || err.message).trim());
}

// Counted BEFORE the dump. A count taken afterwards would describe a
// different database than the one in the file.
const rows = psql(
  "select table_name from information_schema.tables " +
    "where table_schema='public' and table_type='BASE TABLE' order by table_name"
)
  .split("\n")
  .filter(Boolean);

if (!rows.length) die("The database has no tables in the public schema. Wrong database?");

const counts = {};
const digests = {};
for (const t of rows) {
  counts[t] = Number(psql(`select count(*) from "${t}"`));
  // A row count cannot see an emptied column. This rehearsal was written
  // against a table of 1,068 embeddings, and every count would have passed
  // with every vector set to NULL. The digest is over the whole row text,
  // ordered by it, so it needs no knowledge of the primary key and does not
  // depend on physical row order.
  digests[t] = fast
    ? null
    : psql(`select coalesce(md5(string_agg(x, E'\\n' order by x)), 'empty') from (select t::text as x from "${t}" t) s`);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
mkdirSync(outDir, { recursive: true });
const dumpPath = join(outDir, `atlas-${stamp}.dump`);

// -Fc so pg_restore can read it selectively and verify its own table of
// contents. --no-owner/--no-acl so the dump restores into a branch or a
// scratch database owned by somebody else, which is the whole point of
// rehearsing it.
try {
  execFileSync("pg_dump", ["-Fc", "--no-owner", "--no-acl", "-d", url, "-f", dumpPath], {
    stdio: ["ignore", "inherit", "inherit"],
  });
} catch (err) {
  die("pg_dump failed: " + String(err.message).trim());
}

// A dump that pg_restore cannot list is not a backup, and this is the only
// check that costs nothing and catches a truncated file.
let toc;
try {
  toc = execFileSync("pg_restore", ["-l", dumpPath], { encoding: "utf8" });
} catch (err) {
  die("The dump was written but pg_restore cannot read it: " + String(err.message).trim());
}

const missing = rows.filter((t) => !new RegExp(`TABLE DATA public ${t}\\b`).test(toc) && counts[t] > 0);
if (missing.length)
  die("These non-empty tables are missing from the dump: " + missing.join(", "));

const bytes = statSync(dumpPath).size;
const sha256 = createHash("sha256").update(readFileSync(dumpPath)).digest("hex");

const manifest = {
  takenAt: new Date().toISOString(),
  serverVersion,
  host: new URL(url).host,
  database: new URL(url).pathname.replace(/^\//, ""),
  dump: { file: dumpPath.split("/").pop(), bytes, sha256 },
  tables: rows.length,
  counts,
  totalRows: Object.values(counts).reduce((a, b) => a + b, 0),
  digests: fast ? null : digests,
};
const manifestPath = dumpPath.replace(/\.dump$/, ".manifest.json");
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

console.log(`
  Backed up ${manifest.tables} tables, ${manifest.totalRows} rows
  Postgres  ${serverVersion} on ${manifest.host}
  Dump      ${dumpPath}  (${(bytes / 1024 / 1024).toFixed(1)} MB)
  SHA-256   ${sha256}
  Manifest  ${manifestPath}

  This is not yet a backup you can rely on. Rehearse the restore:
    node scripts/restore-rehearsal.mjs --dump ${dumpPath} --target "<scratch url>"
`);
