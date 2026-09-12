/**
 * ATLAS restore rehearsal over Neon's HTTPS SQL endpoint (a.72, s46).
 *
 * An untested backup is a belief, not a backup. This restores what
 * backup-http.mjs wrote into a SCRATCH database and checks it against the
 * manifest table by table, exiting non-zero if one disagrees.
 *
 *   DATABASE_URL=postgres://...  TARGET_DB=atlas_restore_rehearsal \
 *     node scripts/restore-http.mjs
 *
 * Refuses to run when the target is the source database. Refuses a target
 * that already has tables unless FORCE=1. Refuses a dump whose files do not
 * hash to what its own manifest says they should.
 *
 * Schema is applied in two halves so the data lands before the constraints,
 * and keys and checks are created across every table before any foreign key -
 * the first run of this failed on exactly that, which is the entire argument
 * for rehearsing a restore instead of trusting one.
 */
import { neon } from '@neondatabase/serverless';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SRC = (process.env.DATABASE_URL || fs.readFileSync(process.env.HOME + '/.neon_conn', 'utf8')).trim();
const TARGET_DB = process.env.TARGET_DB || 'atlas_restore_rehearsal';
const DUMP = process.env.DUMP || path.join(process.env.HOME, 'atlas-backup/dump');

// ---- guards -------------------------------------------------------------
const srcUrl = new URL(SRC);
const srcDb = srcUrl.pathname.replace(/^\//, '');
if (TARGET_DB === srcDb) {
  console.error(`REFUSED: target database "${TARGET_DB}" is the SOURCE database. A rehearsal never writes to the thing it is rehearsing for.`);
  process.exit(2);
}
const tgtUrl = new URL(SRC);
tgtUrl.pathname = '/' + TARGET_DB;
const sql = neon(tgtUrl.toString());
const q = (t, p) => sql.query(t, p);

const manifest = JSON.parse(fs.readFileSync(path.join(DUMP, 'manifest.json'), 'utf8'));
const schema = fs.readFileSync(path.join(DUMP, 'schema.sql'), 'utf8');

// ---- the dump must be the dump the manifest describes --------------------
let bad = 0;
for (const t of manifest.tables) {
  const body = fs.readFileSync(path.join(DUMP, 'data', t.name + '.ndjson'));
  const sha = crypto.createHash('sha256').update(body).digest('hex');
  if (sha !== t.fileSha256) { console.error(`REFUSED: ${t.name}.ndjson does not match the manifest\n  manifest ${t.fileSha256}\n  on disk  ${sha}`); bad++; }
}
if (crypto.createHash('sha256').update(schema).digest('hex') !== manifest.schemaSha256) {
  console.error('REFUSED: schema.sql does not match the manifest'); bad++;
}
if (bad) process.exit(3);
console.log(`dump verified against its manifest: ${manifest.tables.length} tables, ${manifest.totalRows} rows`);

// ---- target must be empty ------------------------------------------------
const existing = await q(`select count(*)::int as n from pg_tables where schemaname='public'`);
if (existing[0].n > 0) {
  if (process.env.FORCE !== '1') {
    console.error(`REFUSED: "${TARGET_DB}" already has ${existing[0].n} tables. Set FORCE=1 to drop and restore.`);
    process.exit(4);
  }
  console.log(`FORCE: dropping ${existing[0].n} existing tables in "${TARGET_DB}"`);
  await q(`drop schema public cascade`);
  await q(`create schema public`);
}

// ---- apply schema, in two halves so data lands before the constraints ----
const marker = '-- constraints';
const cut = schema.indexOf(marker);
const pre = schema.slice(0, cut);
const post = schema.slice(cut);
/**
 * Split a section of schema.sql into statements. The dump is machine-written
 * and contains no dollar-quoting and no semicolons inside literals, so
 * splitting on a semicolon at end-of-line is safe here - and only here.
 */
const statements = (section) =>
  section
    .split(/;\s*\n/)
    .map((chunk) =>
      chunk
        .split('\n')
        .filter((l) => !/^\s*--/.test(l))
        .join('\n')
        .trim()
    )
    .filter(Boolean);

let n = 0;
for (const st of statements(pre)) { await q(st); n++; }
console.log(`schema: ${n} statements (extensions, sequences, tables)`);

// ---- data ---------------------------------------------------------------
let loaded = 0;
for (const t of manifest.tables) {
  const lines = fs.readFileSync(path.join(DUMP, 'data', t.name + '.ndjson'), 'utf8').split('\n').filter(Boolean);
  const BATCH = 100;
  for (let i = 0; i < lines.length; i += BATCH) {
    const chunk = '[' + lines.slice(i, i + BATCH).join(',') + ']';
    await q(`insert into "${t.name}" select * from jsonb_populate_recordset(null::"${t.name}", $1::jsonb)`, [chunk]);
  }
  loaded += lines.length;
  process.stdout.write(`  ${t.name} ${lines.length}\n`);
}
console.log(`data: ${loaded} rows inserted`);

let m = 0;
for (const st of statements(post)) { await q(st); m++; }
console.log(`schema: ${m} statements (constraints, indexes, sequence positions)`);

// ---- verify -------------------------------------------------------------
let fails = 0;
for (const t of manifest.tables) {
  const [{ n: rows }] = await q(`select count(*)::int as n from "${t.name}"`);
  const [{ d }] = await q(`select coalesce(md5(string_agg(x, E'\\n' order by x)), 'EMPTY') as d from (select to_jsonb(tt)::text as x from "${t.name}" tt) s`);
  const okRows = rows === t.rows, okDigest = d === t.digest;
  if (!okRows || !okDigest) { fails++; console.log(`  FAIL ${t.name}: rows ${rows}/${t.rows} digest ${okDigest ? 'ok' : d + ' != ' + t.digest}`); }
  else console.log(`  ok   ${t.name.padEnd(22)} ${String(rows).padStart(5)} rows, contents identical`);
}
console.log(fails === 0
  ? `\nRESTORE VERIFIED: ${manifest.tables.length}/${manifest.tables.length} tables, ${manifest.totalRows}/${manifest.totalRows} rows, every content digest identical.`
  : `\nRESTORE FAILED: ${fails} table(s) disagree.`);
process.exit(fails === 0 ? 0 : 1);
