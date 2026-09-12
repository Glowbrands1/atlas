#!/usr/bin/env node
/**
 * S25, part two — the half that makes the backup true.
 *
 * "An untested backup is a belief." This restores a dump into a scratch
 * database and then checks, table by table, that what came back is what the
 * manifest said went in. It exits non-zero if a single count disagrees, so it
 * can sit in a nightly job and be the thing that notices.
 *
 * On Neon the cheap scratch target is a BRANCH: it is a copy-on-write clone,
 * it costs nothing, it is instant, and deleting it afterwards leaves no
 * trace. Create one in the dashboard (Branches → New branch), restore into
 * it, read the PASS line, delete it.
 *
 *   node scripts/restore-rehearsal.mjs --dump ./backups/atlas-....dump \
 *                                      --target "postgres://...branch..."
 *
 * Guards, because this command's failure mode is catastrophic:
 *   - refuses a target that matches the manifest's source host AND database
 *   - refuses a target that already has tables, unless --force
 *   - refuses a pooled connection string
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i].replace(/^--/, ""), process.argv[i + 1]);

const dump = args.get("dump");
const target = args.get("target") || process.env.RESTORE_TARGET_URL || "";
const force = process.argv.includes("--force");
/**
 * --verify-only re-checks a database that has ALREADY been restored, without
 * touching it. Useful for confirming a restore days later, and it is how the
 * digest check itself was tested: restore honestly, damage one column, then
 * verify and watch it fail.
 */
const verifyOnly = process.argv.includes("--verify-only");

function die(msg) {
  console.error("\n  " + msg + "\n");
  process.exit(1);
}

if (!dump) die("Pass --dump <file>.");
if (!existsSync(dump)) die("No such dump file: " + dump);
if (!target) die("Pass --target <scratch database url>.");
if (/-pooler\./.test(target)) die("That is the pooled connection string. pg_restore needs the direct one.");

const manifestPath = dump.replace(/\.dump$/, ".manifest.json");
if (!existsSync(manifestPath))
  die("No manifest beside the dump (" + manifestPath + ").\n  Without it there is nothing to check the restore against.");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

// The dump may have travelled. If it changed on the way, everything below is
// measuring the wrong file.
const sha = createHash("sha256").update(readFileSync(dump)).digest("hex");
if (sha !== manifest.dump.sha256)
  die("The dump does not match its manifest.\n  expected " + manifest.dump.sha256 + "\n  actual   " + sha);

const t = new URL(target);
if (t.host === manifest.host && t.pathname.replace(/^\//, "") === manifest.database)
  die(
    "The target is the database this dump came FROM (" +
      manifest.host +
      "/" +
      manifest.database +
      ").\n  A rehearsal restores somewhere else. Make a Neon branch and point at that."
  );

function psql(sql) {
  return execFileSync("psql", [target, "-tAq", "-c", sql], { encoding: "utf8" }).trim();
}

let existing;
try {
  existing = psql(
    "select count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE'"
  );
} catch (err) {
  die("Could not reach the target.\n  " + String(err.stderr || err.message).trim());
}
if (Number(existing) > 0 && !force && !verifyOnly)
  die(
    "The target already has " + existing + " tables. Refusing to restore over it.\n" +
      "  Use an empty database or a fresh branch. --force overrides, and you should be sure."
  );

if (verifyOnly) {
  console.log("  Verifying " + t.host + t.pathname + " against " + manifest.dump.file + " (no restore) ...");
} else {
  console.log("  Restoring " + manifest.dump.file + " into " + t.host + t.pathname + " ...");
}
if (!verifyOnly) try {
  execFileSync(
    "pg_restore",
    ["--no-owner", "--no-acl", "--exit-on-error", "-d", target, dump],
    { stdio: ["ignore", "inherit", "pipe"] }
  );
} catch (err) {
  // pg_restore is noisy about extensions it cannot create; surface it whole
  // rather than guessing which line mattered.
  die("pg_restore failed:\n" + String(err.stderr || err.message).trim());
}

const results = [];
for (const [table, expected] of Object.entries(manifest.counts)) {
  let actual = null;
  let digest = null;
  try {
    actual = Number(psql(`select count(*) from "${table}"`));
    if (manifest.digests)
      digest = psql(
        `select coalesce(md5(string_agg(x, E'\\n' order by x)), 'empty') from (select t::text as x from "${table}" t) s`
      );
  } catch {
    actual = null; // table missing entirely
  }
  const wanted = manifest.digests ? manifest.digests[table] : null;
  // Counts prove the rows arrived; the digest proves their CONTENTS did.
  // Without it a restore that silently nulled a column reads as a pass.
  const sameContent = !manifest.digests || digest === wanted;
  results.push({
    table,
    expected,
    actual,
    ok: actual === expected && sameContent,
    why: actual !== expected ? "row count" : sameContent ? "" : "contents differ",
  });
}

const bad = results.filter((r) => !r.ok);
const width = Math.max(...results.map((r) => r.table.length));
for (const r of results)
  console.log(
    "  " +
      (r.ok ? "ok  " : "FAIL") +
      "  " +
      r.table.padEnd(width) +
      "  expected " +
      String(r.expected).padStart(6) +
      "   got " +
      (r.actual === null ? "  MISSING" : String(r.actual).padStart(6)) +
      (r.why ? "   <- " + r.why : "")
  );

const restoredRows = results.reduce((a, r) => a + (r.actual ?? 0), 0);
console.log(
  "\n  " +
    (bad.length ? "RESTORE REHEARSAL FAILED" : "RESTORE REHEARSAL PASSED") +
    " — " +
    (results.length - bad.length) +
    "/" +
    results.length +
    " tables, " +
    restoredRows +
    "/" +
    manifest.totalRows +
    " rows"
);
if (bad.length) {
  console.log("  mismatched: " + bad.map((b) => b.table).join(", ") + "\n");
  process.exit(1);
}
console.log("  Delete the scratch branch now; it has a copy of everything.\n");
