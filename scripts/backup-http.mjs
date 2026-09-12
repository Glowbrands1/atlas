/**
 * ATLAS backup over Neon's HTTPS SQL endpoint (a.72, s46).
 *
 * WHY THIS EXISTS BESIDE scripts/backup.mjs. That script shells out to
 * pg_dump, and pg_dump could not be used at all from the session that finally
 * ran S25, for two independent reasons found by trying:
 *
 *   1. The agent sandbox has HTTPS egress only. Postgres on 5432 is not
 *      reachable from it - tested with a raw socket and with psql.
 *   2. The database is PostgreSQL 18.6. A pg_dump older than its server
 *      refuses to run, and 16.x is what most machines have to hand.
 *
 * Neon's SQL-over-HTTPS endpoint has neither problem, so this takes the same
 * backup through it: schema read from the live catalog, every row of every
 * table, and - the part that earns its place - a CONTENT DIGEST PER TABLE
 * computed by the server. A restore that puts all 1,068 memories back with
 * the embedding column silently NULLed passes every row count and fails on
 * contents. That was proved here, not assumed: see the backup notes (not included in this copy).
 *
 *   DATABASE_URL=postgres://...  node scripts/backup-http.mjs
 *
 * Writes dump/schema.sql, dump/manifest.json and dump/data/<table>.ndjson.
 * Use the DIRECT connection string. A pooled one works for this (the HTTP
 * endpoint is not a long session) but stay consistent with the pg_dump path.
 */
import { neon } from '@neondatabase/serverless';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const conn = (process.env.DATABASE_URL || fs.readFileSync(process.env.HOME + '/.neon_conn', 'utf8')).trim();
const sql = neon(conn);
const OUT = process.env.OUT || path.join(process.env.HOME, 'atlas-backup/dump');
fs.mkdirSync(path.join(OUT, 'data'), { recursive: true });

const q = (text, params) => sql.query(text, params);

const [{ version, current_database: db }] = await q('select version(), current_database()');
const exts = await q(`select extname, extversion from pg_extension order by extname`);
const tables = (await q(`select tablename from pg_tables where schemaname='public' order by tablename`)).map(r => r.tablename);

// ---------- schema ----------
let ddl = `-- ATLAS logical dump, schema section\n-- server: ${version}\n-- database: ${db}\n\n`;
for (const e of exts) if (e.extname !== 'plpgsql') ddl += `CREATE EXTENSION IF NOT EXISTS "${e.extname}";\n`;
ddl += '\n-- sequences must exist before the tables whose defaults call nextval on them\n';
const seqsPre = await q(`select sequencename, data_type, start_value, min_value, max_value, increment_by
                         from pg_sequences where schemaname='public' order by sequencename`);
for (const s of seqsPre) {
  ddl += `CREATE SEQUENCE "${s.sequencename}" AS ${s.data_type} INCREMENT BY ${s.increment_by} MINVALUE ${s.min_value} MAXVALUE ${s.max_value} START WITH ${s.start_value};\n`;
}
ddl += '\n';

for (const t of tables) {
  const cols = await q(`
    select a.attname, format_type(a.atttypid, a.atttypmod) as typ, a.attnotnull,
           pg_get_expr(d.adbin, d.adrelid) as def
    from pg_attribute a
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped
    order by a.attnum`, [`public."${t}"`]);
  ddl += `CREATE TABLE "${t}" (\n`;
  ddl += cols.map(c =>
    `  "${c.attname}" ${c.typ}` +
    (c.def ? ` DEFAULT ${c.def}` : '') +
    (c.attnotnull ? ' NOT NULL' : '')
  ).join(',\n');
  ddl += `\n);\n`;
}
// Two passes, and the order is not cosmetic: a foreign key cannot be created
// before the PRIMARY KEY it points at exists. Doing this per-table put
// project_entries' FK ahead of projects' PK and the restore refused - found
// by running a real restore, which is the entire argument for rehearsing one.
ddl += '\n-- constraints: keys and checks first, across every table\n';
for (const pass of [0, 1]) {
  if (pass === 1) ddl += '\n-- constraints: foreign keys, once every key they reference exists\n';
  for (const t of tables) {
    const cons = await q(`
      select conname, pg_get_constraintdef(oid) as def, contype
      from pg_constraint where conrelid = $1::regclass
      order by case contype when 'p' then 0 when 'u' then 1 when 'c' then 2 else 3 end, conname`,
      [`public."${t}"`]);
    for (const c of cons) {
      const isFk = c.contype === 'f';
      if ((pass === 1) !== isFk) continue;
      ddl += `ALTER TABLE "${t}" ADD CONSTRAINT "${c.conname}" ${c.def};\n`;
    }
  }
}
ddl += '\n-- indexes (constraint-backed ones are skipped by IF NOT EXISTS semantics below)\n';
const idx = await q(`
  select i.indexdef, i.indexname from pg_indexes i
  where i.schemaname='public'
    and not exists (select 1 from pg_constraint c where c.conname = i.indexname)
  order by i.tablename, i.indexname`);
for (const i of idx) ddl += i.indexdef + ';\n';

const seqOwn = await q(`
  select s.relname as seq, t.relname as tbl, a.attname as col
  from pg_class s
  join pg_depend d on d.objid = s.oid and d.classid = 'pg_class'::regclass and d.deptype = 'a'
  join pg_class t on t.oid = d.refobjid
  join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
  join pg_namespace n on n.oid = s.relnamespace
  where s.relkind = 'S' and n.nspname = 'public'
  order by s.relname`);
ddl += '\n-- sequence ownership\n';
for (const o of seqOwn) ddl += `ALTER SEQUENCE "${o.seq}" OWNED BY "${o.tbl}"."${o.col}";\n`;
const seqs = await q(`select schemaname, sequencename, last_value from pg_sequences where schemaname='public' order by sequencename`);
ddl += '\n-- sequence positions\n';
for (const s of seqs) {
  if (s.last_value !== null) ddl += `SELECT setval('public."${s.sequencename}"', ${s.last_value}, true);\n`;
}
fs.writeFileSync(path.join(OUT, 'schema.sql'), ddl);

// ---------- data + digests ----------
const manifest = { generatedAt: new Date().toISOString(), server: version, database: db,
  extensions: exts.map(e => `${e.extname}@${e.extversion}`), tables: [] };

let totalRows = 0;
for (const t of tables) {
  const [{ n }] = await q(`select count(*)::int as n from "${t}"`);
  // Server-side digest: independent of how this client serialises anything.
  const [{ d }] = await q(
    `select coalesce(md5(string_agg(x, E'\\n' order by x)), 'EMPTY') as d
     from (select to_jsonb(tt)::text as x from "${t}" tt) s`);
  const rows = [];
  const PAGE = 100;
  for (let off = 0; off < n; off += PAGE) {
    const page = await q(
      `select to_jsonb(tt)::text as x from "${t}" tt order by to_jsonb(tt)::text limit ${PAGE} offset ${off}`);
    for (const r of page) rows.push(r.x);
  }
  if (rows.length !== n) throw new Error(`${t}: paged ${rows.length} of ${n}`);
  const body = rows.join('\n') + (rows.length ? '\n' : '');
  fs.writeFileSync(path.join(OUT, 'data', t + '.ndjson'), body);
  manifest.tables.push({
    name: t, rows: n, digest: d,
    fileSha256: crypto.createHash('sha256').update(body).digest('hex'),
    bytes: Buffer.byteLength(body),
  });
  totalRows += n;
  console.log(`${t.padEnd(22)} ${String(n).padStart(5)} rows  md5=${d.slice(0, 12)}`);
}
manifest.totalRows = totalRows;
manifest.schemaSha256 = crypto.createHash('sha256').update(ddl).digest('hex');
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log('TOTAL ' + totalRows + ' rows across ' + tables.length + ' tables');
