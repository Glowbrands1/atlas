import { db, councilSessions, councilTurns } from "@/db";
import { asc, eq, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { getProvider } from "./providers";
import { runOnPc, helperConfigured, helperLastSeen } from "./helper";

/**
 * a.88 - the Ledger, part A: ingest (build queue item 2A).
 *
 * the Owner's question is "what did I decide about X, and when" - and the answer
 * has to come with its source. Until now the record of those decisions was
 * spread over three places ATLAS could not read as one thing: the Cowork
 * handoffs on the claude.ai project (which ATLAS's server cannot reach at all),
 * the `_CURRENT.md` / `APP_CHANGELOG.md` / `LEDGER-*.md` files in the three
 * project folders on the Owner's PC, and ATLAS's own council sessions. This module
 * reads all three, read-only, and keeps two tables:
 *
 *   ledger_sources - one row per document, with the SHA-256 of the content
 *                    that was indexed. A document whose hash has not moved is
 *                    never sent to a model again. That is the whole cost
 *                    story: one fast-tier call per NEW or CHANGED document.
 *   ledger_entries - the decisions and statements extracted from it, each
 *                    with a date, a project, a one-or-two-line statement, a
 *                    verbatim quote from the source, and a link back to the
 *                    exact line.
 *
 * THREE ORIGINS, THREE TRANSPORTS.
 *   doc     - the Project docs. The server cannot read claude.ai, so a Cowork
 *             session pushes them through POST /api/admin/ledger {op:"ingest"}
 *             (ATLAS-MAP §4/§10). The same docs are also copied into
 *             Atlas/07_…__ledger-sources on the PC as the on-disk record.
 *   pc      - ledgers and changelogs under ~/Documents/Claude Projects, found
 *             and read through the PC helper (`shell` commands that print
 *             JSON). Cheap fingerprint first (size + mtime), full read and
 *             hash only when that moved.
 *   council - every council_sessions row with a synthesis turn. The question
 *             and the synthesis are the document; the link is /learning.
 *
 * THE ACME RULE (queue rule 4). Acme's ledgers and changelogs are indexed;
 * nothing under a case ever is. `isForbiddenPath` is the gate and it is
 * tested; it runs on every path from every origin, before any read.
 *
 * Everything that decides something is pure and exported, so it can be
 * asserted without Postgres, a PC or an API key: project inference, the
 * forbidden-path rule, the extraction parser, the dedupe hash, the line
 * locator and the PC-result unwrapper.
 */

export type LedgerOrigin = "doc" | "pc" | "council";
export type EntryKind = "decision" | "reversal" | "statement" | "open";
export const ENTRY_KINDS: EntryKind[] = ["decision", "reversal", "statement", "open"];

/** Longest document the extractor is given, in characters. */
export const MAX_DOC_CHARS = 90_000;
/** Hard ceiling on entries kept from one document. */
export const MAX_ENTRIES_PER_DOC = 60;
/** Files read from the PC per run - each is one helper round-trip. */
export const PC_BUDGET_DEFAULT = 8;
/** Council sessions indexed per run. */
export const COUNCIL_BUDGET_DEFAULT = 25;
export const PC_READ_TIMEOUT_MS = 25_000;
/**
 * a.90: a run stops STARTING documents after this long, so one route call
 * (Vercel caps it at 300 s) always returns with what it has instead of dying
 * mid-document. The first live PC run took ~7 minutes for eight files and
 * only survived because the extraction happened to be fast.
 */
export const RUN_DEADLINE_MS = 150_000;

/**
 * Where the Owner's project folders live, RELATIVE TO THEIR HOME FOLDER on the PC.
 *
 * Set ATLAS_PROJECTS_DIR to move it without a code change. The default is the
 * historical location; Owner's are actually under the Documents folder, which is exactly
 * the kind of thing that differs per machine and should not be a literal in
 * three files. Verified the hard way: the marker check reported every project
 * MISSING because it was looking in Documents.
 */
export const PROJECT_ROOT =
  process.env.ATLAS_PROJECTS_DIR ?? "Documents/Claude Projects";

// ── Pure rules ──────────────────────────────────────────────────────

/** Which project a source belongs to, from its path alone. */
export function projectFor(path: string, fallback = "Atlas"): string {
  const p = path.toLowerCase();
  const m = path.replace(/\\/g, "/").match(/claude projects\/([^/]+)\//i);
  if (m) {
    const seg = m[1].toLowerCase();
    if (seg.startsWith("acme")) return "Acme";
    if (seg.startsWith("orion")) return "Orion";
    if (seg.startsWith("atlas")) return "Atlas";
    return m[1];
  }
  if (p.includes("acme workspace")) return "Acme";
  const base = p.split("/").pop() ?? p;
  if (/acme/.test(base)) return "Acme";
  if (/orion/.test(base)) return "Orion";
  return fallback;
}

/**
 * The Acme isolation gate. True for anything that lives under a case, a
 * client record or the Acme database exports. Applied to every path from
 * every origin before any read.
 */
export function isForbiddenPath(path: string): boolean {
  const p = path.toLowerCase().replace(/\\/g, "/");
  if (/(^|\/)cases?(\/|$)/.test(p)) return true;
  if (/(^|\/)case[-_ ][^/]*(\/|$)/.test(p)) return true;
  if (/(^|\/)clients?(\/|$)/.test(p)) return true;
  if (/\.(sqlite|db|env|pem|key)$/.test(p)) return true;
  return false;
}

/** Filenames the PC walk treats as ledger material. */
export const LEDGER_FILE_PATTERNS: RegExp[] = [
  /^ledger[-_ ].*\.md$/i,
  /^_current\.md$/i,
  /^app_changelog\.md$/i,
  /^app_current_state\.md$/i,
  /^handoff[-_ ].*\.md$/i,
  /^handoff-for-next-chat\.md$/i,
  /^.*_report_.*\.md$/i,
  /^atlas-next-chat\.md$/i,
  /^recovery_readme\.md$/i,
  /^changelog\.md$/i,
  /^decisions?\.md$/i,
];

export function isLedgerFile(path: string): boolean {
  // Windows port: the PC walk returns backslash paths ("C:\\Users\\...\\LEDGER.md").
  // Splitting on "/" alone left `base` holding the WHOLE path, which matches
  // none of the anchored patterns below - so every ledger file on a Windows
  // machine was silently rejected and the walk reported "no ledger files".
  // Normalising first is the whole fix; projectFor and isForbiddenPath already
  // did this, and this function was the one that did not.
  const norm = String(path).replace(/\\/g, "/");
  const base = (norm.split("/").pop() ?? "").trim();
  if (LEDGER_FILE_PATTERNS.some((r) => r.test(base))) return true;
  // Anything inside a ledger-sources folder (the Project-doc mirror).
  return /ledger-sources[^/]*\/.*\.md$/i.test(norm);
}

export function sha256(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

/** Dedupe key: same project, same statement (whitespace/case-folded). */
export function entryHash(project: string, statement: string): string {
  const norm = statement.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return sha256(`${project.toLowerCase()}|${norm}`).slice(0, 32);
}

export interface ExtractedEntry {
  date: string | null; // YYYY-MM-DD
  kind: EntryKind;
  statement: string;
  quote: string;
}

/**
 * Parse the model's reply. Tolerant of a fenced block and of prose around
 * the JSON; strict about the shape of each item. Anything that is not a
 * usable entry is dropped, never guessed at - "skipping beats defaulting".
 *
 * a.94: tolerant of a TRUNCATED reply too. The s56 queue.md (24 kB, dozens
 * of candidate decisions) hit the extraction's maxTokens mid-array; the old
 * parser found no closing bracket and returned [] - which ingestDocument
 * recorded as "indexed, 0 entries". A document full of decisions silently
 * became an empty one, twice, reproducibly ("distinguish 'nothing happened'
 * from 'I understood nothing'"). A cut array now yields its complete prefix:
 * everything up to the last complete item.
 */
export function parseExtraction(raw: string): ExtractedEntry[] {
  let text = raw.trim();
  // a.105 (found live in the Forge, latent here): strip a fence only when
  // the reply IS fenced - a quote carrying backticks must not trigger the
  // extraction and destroy the array around it.
  const fence = text.startsWith("```") ? text.match(/```(?:json)?\s*([\s\S]*?)```/i) : null;
  if (fence) text = fence[1].trim();
  const start = text.indexOf("[");
  if (start === -1) return [];
  const end = text.lastIndexOf("]");
  let arr: unknown = null;
  if (end > start) {
    try {
      arr = JSON.parse(text.slice(start, end + 1));
    } catch {
      arr = null;
    }
  }
  if (arr === null) {
    // No closing bracket, or unparseable: the reply was probably cut.
    // Keep the complete items - close the array after the last complete '}'.
    const lastBrace = text.lastIndexOf("}");
    if (lastBrace > start) {
      try {
        arr = JSON.parse(text.slice(start, lastBrace + 1) + "]");
      } catch {
        return [];
      }
    } else return [];
  }
  if (!Array.isArray(arr)) return [];
  const out: ExtractedEntry[] = [];
  for (const item of arr) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const statement = typeof o.statement === "string" ? o.statement.trim() : "";
    if (statement.length < 8 || statement.length > 600) continue;
    const kindRaw = typeof o.kind === "string" ? o.kind.toLowerCase().trim() : "";
    const kind = (ENTRY_KINDS as string[]).includes(kindRaw)
      ? (kindRaw as EntryKind)
      : "statement";
    const quote = typeof o.quote === "string" ? o.quote.trim().slice(0, 400) : "";
    let date: string | null = null;
    if (typeof o.date === "string") {
      const m = o.date.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (m) {
        const y = Number(m[1]);
        const mo = Number(m[2]);
        const d = Number(m[3]);
        if (y >= 2020 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)
          date = `${m[1]}-${m[2]}-${m[3]}`;
      }
    }
    out.push({ date, kind, statement, quote });
    if (out.length >= MAX_ENTRIES_PER_DOC) break;
  }
  return out;
}

/**
 * 1-based line of the quote inside the document, or null. Tries the whole
 * quote, then its first 40 characters, so a quote the model trimmed at the
 * end still lands on the right line.
 */
export function locateLine(content: string, quote: string): number | null {
  if (!quote) return null;
  const tryFind = (needle: string): number | null => {
    const i = content.indexOf(needle);
    if (i === -1) return null;
    return content.slice(0, i).split("\n").length;
  };
  const q = quote.trim();
  return tryFind(q) ?? tryFind(q.slice(0, 40)) ?? (q.length > 24 ? tryFind(q.slice(0, 24)) : null);
}

export function buildLink(origin: LedgerOrigin, path: string, line: number | null): string {
  const frag = line ? `#L${line}` : "";
  if (origin === "doc") return `project-doc://${path}${frag}`;
  if (origin === "council") return `/learning?session=${path.replace(/^council:/, "")}`;
  return `file://${encodeURI(path)}${frag}`;
}

/**
 * The helper returns whatever the daemon printed, as a string. Several shapes
 * have been seen across its life: a bare string, {ok, stdout}, {ok, output},
 * {ok, result}, {ok, content}. Take the first that is a string.
 */
export function unwrapPc(raw: string): { ok: boolean; text: string; error?: string } {
  if (!raw) return { ok: false, text: "", error: "empty" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: true, text: raw };
  }
  if (typeof parsed === "string") return { ok: true, text: parsed };
  if (!parsed || typeof parsed !== "object") return { ok: true, text: raw };
  const o = parsed as Record<string, unknown>;
  // a.89: the shell daemon answers {ok, result:{code, stdout, stderr}} -
  // the text is one level down. Seen live in s55; a.88 read the outer
  // object, found no string, and reported "no ledger files".
  const inner =
    o.result && typeof o.result === "object" ? (o.result as Record<string, unknown>) : null;
  const text = [o.stdout, o.output, o.result, o.content, o.data, inner?.stdout, inner?.output]
    .find((v) => typeof v === "string") as string | undefined;
  if (inner && typeof inner.code === "number" && inner.code !== 0 && !text)
    return {
      ok: false,
      text: "",
      error: typeof inner.stderr === "string" && inner.stderr ? inner.stderr.slice(0, 300) : `exit ${inner.code}`,
    };
  if (o.ok === false)
    return {
      ok: false,
      text: text ?? "",
      error: typeof o.error === "string" ? o.error : "PC helper refused",
    };
  if (text === undefined) return { ok: true, text: raw };
  return { ok: true, text };
}

export interface PcFileStat {
  path: string;
  size: number;
  mtime: number;
}

/**
 * Parse what the walk command prints - one `size<TAB>mtime<TAB>path` line per
 * file (a.89) or, from an older daemon, a JSON array - and drop anything
 * forbidden or not a ledger file.
 */
export function parsePcListing(text: string): PcFileStat[] {
  const items: unknown[] = [];
  const trimmed = text.trim();
  if (trimmed.startsWith("[")) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) items.push(...arr);
    } catch {
      /* fall through to lines */
    }
  }
  if (!items.length) {
    for (const line of trimmed.split("\n")) {
      const m = line.match(/^(\d+)\t(\d+)\t(.+)$/);
      if (m) items.push({ size: Number(m[1]), mtime: Number(m[2]) * 1000, path: m[3] });
    }
  }
  const out: PcFileStat[] = [];
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const o = it as Record<string, unknown>;
    if (typeof o.path !== "string") continue;
    if (isForbiddenPath(o.path) || !isLedgerFile(o.path)) continue;
    out.push({
      path: o.path,
      size: typeof o.size === "number" ? o.size : 0,
      mtime: typeof o.mtime === "number" ? o.mtime : 0,
    });
  }
  return out;
}

/**
 * The shell command that lists candidate files. a.88 used a Node one-liner;
 * the helper daemon's shell has no `node` on its PATH (s55, seen live), so
 * this is plain find + BSD stat, one `size<TAB>mtime<TAB>path` line per
 * Markdown file under 400 kB, skipping node_modules and .git. The case and
 * client exclusions are applied in `parsePcListing`, not here, so they are
 * the tested rule and not a second copy of it.
 */
export const PC_READ_SENTINEL = "ATLAS_READ_OK\n";

export function pcWalkCommand(root = `$HOME/${PROJECT_ROOT}`): string {
  // Windows port: the BSD original was `find ... -exec stat -f '%z%t%m%t%N'`.
  // `stat -f` is BSD-only (GNU wants -c) and `find` is not on a stock Windows
  // box at all, so this is PowerShell. The OUTPUT CONTRACT is unchanged:
  // size, mtime-in-seconds, path - tab separated, one file per line - because
  // parsePcListing already parses exactly that.
  //
  // Tabs are joined with [char]9 rather than written as a backtick-t escape:
  // the command travels through a TS template literal, a JSON payload and a
  // PowerShell parser, and a literal tab survives all three unambiguously.
  //
  // $HOME resolves in PowerShell, and forward slashes are accepted in paths,
  // so the default root needs no rewriting.
  return (
    `Get-ChildItem -LiteralPath "${root}" -Recurse -Depth 8 -File -Filter *.md -ErrorAction SilentlyContinue | ` +
    `Where-Object { $_.Length -lt 409600 -and $_.FullName -notmatch '\\\\(node_modules|\\.git)\\\\' } | ` +
    `ForEach-Object { ($_.Length, [int64]($_.LastWriteTimeUtc - [datetime]'1970-01-01').TotalSeconds, $_.FullName) -join [char]9 }`
  );
}

export function pcReadCommand(path: string): string {
  // The sentinel marks "the file follows", so a warning printed before the
  // content cannot be mistaken for the first line of the file. Write-Output
  // supplies the trailing newline the sentinel constant expects.
  return `Write-Output 'ATLAS_READ_OK'; Get-Content -LiteralPath '${psQuote(path)}' -Raw -Encoding UTF8`;
}

/**
 * Escape a path for a PowerShell SINGLE-quoted string, where the only
 * metacharacter is the quote itself and it is escaped by doubling.
 * Single quotes are used deliberately: inside them PowerShell expands
 * nothing, so `$`, backticks and backslashes in a Windows path are literal.
 */
function psQuote(path: string): string {
  return String(path).replace(/'/g, "''");
}

/** The read command prints the sentinel then the file; older daemons printed {content}. */
export function parsePcRead(text: string): string | null {
  if (text.startsWith(PC_READ_SENTINEL)) return text.slice(PC_READ_SENTINEL.length);
  const t = text.trim();
  if (!t.startsWith("{")) return t.length ? t : null;
  try {
    const o = JSON.parse(t) as Record<string, unknown>;
    if (typeof o.content === "string") return o.content;
  } catch {
    /* fall through */
  }
  return null;
}

// ── Schema (lazy, like uptime.ts) ───────────────────────────────────

let schemaReady: Promise<boolean> | null = null;
export function ensureLedgerSchema(): Promise<boolean> {
  if (!schemaReady) {
    schemaReady = (async () => {
      try {
        await db.execute(sql`CREATE TABLE IF NOT EXISTS ledger_sources (
          id serial PRIMARY KEY,
          origin text NOT NULL,
          project text NOT NULL,
          path text NOT NULL UNIQUE,
          title text NOT NULL DEFAULT '',
          sha256 text NOT NULL DEFAULT '',
          fingerprint text NOT NULL DEFAULT '',
          bytes int NOT NULL DEFAULT 0,
          entries int NOT NULL DEFAULT 0,
          indexed_at timestamptz,
          error text,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )`);
        await db.execute(sql`CREATE TABLE IF NOT EXISTS ledger_entries (
          id serial PRIMARY KEY,
          source_id int NOT NULL REFERENCES ledger_sources(id) ON DELETE CASCADE,
          project text NOT NULL,
          kind text NOT NULL DEFAULT 'statement',
          date date,
          statement text NOT NULL,
          quote text NOT NULL DEFAULT '',
          line int,
          link text NOT NULL DEFAULT '',
          hash text NOT NULL UNIQUE,
          created_at timestamptz NOT NULL DEFAULT now()
        )`);
        // a.90: a second copy of a document (the PC mirror of a Project doc)
        // is recorded but never sent to a model - see ingestDocument.
        await db.execute(
          sql`ALTER TABLE ledger_sources ADD COLUMN IF NOT EXISTS duplicate_of int`
        );
        await db.execute(
          sql`CREATE INDEX IF NOT EXISTS ledger_entries_project_date ON ledger_entries (project, date DESC)`
        );
        await db.execute(
          sql`CREATE INDEX IF NOT EXISTS ledger_entries_fts ON ledger_entries USING gin (to_tsvector('english', statement || ' ' || quote))`
        );
        return true;
      } catch (err) {
        console.error("ledger: schema bootstrap failed", err);
        schemaReady = null;
        return false;
      }
    })();
  }
  return schemaReady;
}

// ── Extraction ──────────────────────────────────────────────────────

const EXTRACTION_SYSTEM = `You are the ledger module of ATLAS, the Owner's personal AI. You read ONE document from the Owner's working record - a session handoff, a queue, a changelog, a _CURRENT.md, a report, or a council session - and list the decisions and durable statements in it, so that later the Owner can ask "what did I decide about X, and when" and be shown the source.

Return a JSON array, nothing else. Each item:
{"date":"YYYY-MM-DD or null","kind":"decision|reversal|statement|open","statement":"one or two lines, self-contained, past tense, naming the thing decided","quote":"a SHORT verbatim excerpt (under 25 words) copied exactly from the document, on the line the statement came from"}

Rules:
- decision: something was chosen, approved, shipped, closed, or ruled. reversal: an earlier decision was undone or changed. open: explicitly left undecided or "needs the Owner". statement: a durable fact about the project worth remembering.
- Prefer decisions. Skip routine narration, test counts, and restatements of the same decision. 5 to 30 items for a long document; zero is a valid answer.
- Session narration is NOT a statement: "the session shipped X", "N tests pass", "files A and B changed", "the zip was written" describe a working session's activity, not the project. A statement must still be worth knowing a month later. (a.92, from the first spot-check: about one entry in eight was narration.)
- date: the date the decision was made if the document says it; otherwise the document's own date from the hint; otherwise null. Never invent a date.
- quote must be copied exactly, including punctuation, so it can be found in the text. Never paraphrase the quote.
- statement must make sense alone: name the project, the thing, and the outcome. No pronouns without referents.
- Never include secrets, passcodes, tokens or connection strings, even if the document contains them.`;

export async function extractEntries(
  content: string,
  hint: { title: string; project: string; dateHint: string | null }
): Promise<{ entries: ExtractedEntry[]; model: string } | { skipped: string }> {
  const provider = getProvider();
  if (provider.id === "stub") return { skipped: "no provider" };
  const body = content.length > MAX_DOC_CHARS ? content.slice(0, MAX_DOC_CHARS) + "\n\n[truncated]" : content;
  // a.94: 4096 was not enough for a dense 24 kB document - the array was cut
  // mid-item and read as empty. 8192 covers MAX_ENTRIES_PER_DOC comfortably;
  // output tokens are only billed as generated.
  const { content: reply, model } = await provider.chat(
    EXTRACTION_SYSTEM,
    [
      {
        role: "user",
        content:
          `Project: ${hint.project}\nDocument: ${hint.title}\nDocument date hint: ${hint.dateHint ?? "unknown"}\n\n` +
          `<document>\n${body}\n</document>`,
      },
    ],
    { tier: "fast", maxTokens: 8192 }
  );
  return { entries: parseExtraction(reply), model };
}

// ── Indexing one document ───────────────────────────────────────────

export interface IngestDoc {
  origin: LedgerOrigin;
  path: string; // unique key: "claude/handoff-s54.md", "/Users/…/_CURRENT.md", "council:17"
  title: string;
  content: string;
  project?: string;
  dateHint?: string | null;
  fingerprint?: string;
}

export interface IngestResult {
  path: string;
  status: "indexed" | "unchanged" | "duplicate" | "skipped" | "forbidden" | "error";
  entries?: number;
  added?: number;
  note?: string;
}

type SourceRow = { id: number; sha256: string; fingerprint: string };

async function findSource(path: string): Promise<SourceRow | null> {
  const rows = (await db.execute(
    sql`SELECT id, sha256, fingerprint FROM ledger_sources WHERE path = ${path}`
  )) as unknown as SourceRow[];
  return rows[0] ?? null;
}

/**
 * Index one document. Unchanged hash → no model call, no writes beyond a
 * timestamp. Changed → the old entries for that source are replaced, with
 * the global statement-hash dedupe keeping an identical decision from two
 * documents as ONE row (the first source wins, which is the older one).
 */
export async function ingestDocument(doc: IngestDoc): Promise<IngestResult> {
  if (isForbiddenPath(doc.path)) return { path: doc.path, status: "forbidden" };
  if (!(await ensureLedgerSchema())) return { path: doc.path, status: "error", note: "schema" };
  const project = doc.project ?? projectFor(doc.path);
  const content = doc.content ?? "";
  if (!content.trim()) return { path: doc.path, status: "skipped", note: "empty" };
  const hash = sha256(content);
  const existing = await findSource(doc.path);
  if (existing && existing.sha256 === hash) {
    await db.execute(
      sql`UPDATE ledger_sources SET fingerprint = ${doc.fingerprint ?? ""}, updated_at = now() WHERE id = ${existing.id}`
    );
    return { path: doc.path, status: "unchanged" };
  }

  let sourceId: number;
  if (existing) {
    sourceId = existing.id;
    await db.execute(
      sql`UPDATE ledger_sources SET project = ${project}, title = ${doc.title}, bytes = ${Buffer.byteLength(content)}, error = NULL, updated_at = now() WHERE id = ${sourceId}`
    );
  } else {
    const ins = (await db.execute(
      sql`INSERT INTO ledger_sources (origin, project, path, title, bytes) VALUES (${doc.origin}, ${project}, ${doc.path}, ${doc.title}, ${Buffer.byteLength(content)}) RETURNING id`
    )) as unknown as { id: number }[];
    sourceId = ins[0].id;
  }

  // a.90: the same bytes under another path - the PC mirror of a Project
  // doc, or a copied changelog - cost nothing. The first live PC run spent
  // eight model calls re-reading documents the doc origin had just indexed.
  const twin = (await db.execute(
    sql`SELECT id, path FROM ledger_sources WHERE sha256 = ${hash} AND id <> ${sourceId} ORDER BY id LIMIT 1`
  )) as unknown as { id: number; path: string }[];
  if (twin[0]) {
    await db.execute(sql`
      UPDATE ledger_sources
      SET sha256 = ${hash}, fingerprint = ${doc.fingerprint ?? ""}, entries = 0, duplicate_of = ${twin[0].id},
          indexed_at = now(), error = NULL, updated_at = now()
      WHERE id = ${sourceId}`);
    return { path: doc.path, status: "duplicate", note: twin[0].path };
  }

  let extracted: ExtractedEntry[];
  let model = "";
  try {
    const r = await extractEntries(content, {
      title: doc.title,
      project,
      dateHint: doc.dateHint ?? null,
    });
    if ("skipped" in r) {
      await db.execute(sql`UPDATE ledger_sources SET error = ${r.skipped}, updated_at = now() WHERE id = ${sourceId}`);
      return { path: doc.path, status: "skipped", note: r.skipped };
    }
    extracted = r.entries;
    model = r.model;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "extraction failed";
    await db.execute(sql`UPDATE ledger_sources SET error = ${msg.slice(0, 500)}, updated_at = now() WHERE id = ${sourceId}`);
    return { path: doc.path, status: "error", note: msg };
  }

  // Replace this source's entries; the hash dedupe decides what is new.
  await db.execute(sql`DELETE FROM ledger_entries WHERE source_id = ${sourceId}`);
  let added = 0;
  for (const e of extracted) {
    const h = entryHash(project, e.statement);
    const line = locateLine(content, e.quote);
    const link = buildLink(doc.origin, doc.path, line);
    const r = (await db.execute(sql`
      INSERT INTO ledger_entries (source_id, project, kind, date, statement, quote, line, link, hash)
      VALUES (${sourceId}, ${project}, ${e.kind}, ${e.date}, ${e.statement}, ${e.quote}, ${line}, ${link}, ${h})
      ON CONFLICT (hash) DO NOTHING
      RETURNING id`)) as unknown as { id: number }[];
    if (r.length) added++;
  }
  await db.execute(sql`
    UPDATE ledger_sources
    SET sha256 = ${hash}, fingerprint = ${doc.fingerprint ?? ""}, entries = ${added},
        indexed_at = now(), error = NULL, updated_at = now()
    WHERE id = ${sourceId}`);
  return {
    path: doc.path,
    status: "indexed",
    entries: extracted.length,
    added,
    note: model,
  };
}

// ── Origin: council ─────────────────────────────────────────────────

export async function indexCouncil(
  budget = COUNCIL_BUDGET_DEFAULT,
  deadlineMs = RUN_DEADLINE_MS
): Promise<IngestResult[]> {
  if (!(await ensureLedgerSchema())) return [];
  const t0 = Date.now();
  const indexed = (await db.execute(
    sql`SELECT path FROM ledger_sources WHERE origin = 'council' AND sha256 <> ''`
  )) as unknown as { path: string }[];
  const done = new Set(indexed.map((r) => r.path));
  const sessions = await db
    .select({ id: councilSessions.id, question: councilSessions.question, at: councilSessions.createdAt })
    .from(councilSessions)
    .orderBy(asc(councilSessions.id));
  const out: IngestResult[] = [];
  for (const s of sessions) {
    if (out.length >= budget || Date.now() - t0 > deadlineMs) break;
    const key = `council:${s.id}`;
    if (done.has(key)) continue;
    const turns = await db
      .select({ role: councilTurns.role, speaker: councilTurns.speaker, content: councilTurns.content })
      .from(councilTurns)
      .where(eq(councilTurns.sessionId, s.id))
      .orderBy(asc(councilTurns.id));
    const synth = turns.filter((t) => t.role === "synthesis" && t.speaker !== "devils-advocate");
    if (!synth.length) continue; // not finished; try again next run
    const da = turns.filter((t) => t.speaker === "devils-advocate").map((t) => t.content);
    const content =
      `# Council session ${s.id}\n\nQuestion: ${s.question}\n\n## Synthesis\n\n${synth[synth.length - 1].content}` +
      (da.length ? `\n\n## Devil's Advocate\n\n${da.join("\n\n")}` : "");
    out.push(
      await ingestDocument({
        origin: "council",
        path: key,
        title: `Council session ${s.id}: ${s.question.slice(0, 80)}`,
        content,
        project: "Atlas",
        dateHint: s.at ? s.at.toISOString().slice(0, 10) : null,
      })
    );
  }
  return out;
}

// ── Origin: pc  ─────────────────────────────────────────────────────

export async function indexPc(
  budget = PC_BUDGET_DEFAULT,
  deadlineMs = RUN_DEADLINE_MS
): Promise<{
  listed: number;
  results: IngestResult[];
  error?: string;
}> {
  if (!(await ensureLedgerSchema())) return { listed: 0, results: [], error: "schema" };
  const t0 = Date.now();
  if (!helperConfigured()) return { listed: 0, results: [], error: "helper not configured" };
  const seen = await helperLastSeen();
  if (seen === null || seen > 120)
    return { listed: 0, results: [], error: `PC helper not connected (last seen ${seen ?? "never"})` };

  const listing = unwrapPc(await runOnPc("shell", { command: pcWalkCommand() }, PC_READ_TIMEOUT_MS));
  if (!listing.ok) return { listed: 0, results: [], error: listing.error };
  const files = parsePcListing(listing.text);
  if (!files.length) return { listed: 0, results: [], error: "walk returned no ledger files" };

  const known = (await db.execute(
    sql`SELECT path, fingerprint FROM ledger_sources WHERE origin = 'pc'`
  )) as unknown as { path: string; fingerprint: string }[];
  const fp = new Map(known.map((k) => [k.path, k.fingerprint]));

  const results: IngestResult[] = [];
  // a.91: the budget counts documents that reached a model. A duplicate costs
  // one helper read and is then fingerprinted, so it never shows up again;
  // letting it eat the budget made the first pass over the 69-file mirror take
  // nine nights.
  let spent = 0;
  for (const f of files) {
    if (spent >= budget || Date.now() - t0 > deadlineMs) break;
    const fingerprint = `${f.size}|${f.mtime}`;
    if (fp.get(f.path) === fingerprint) continue; // cheap skip, no read
    const read = unwrapPc(await runOnPc("shell", { command: pcReadCommand(f.path) }, PC_READ_TIMEOUT_MS));
    if (!read.ok) {
      results.push({ path: f.path, status: "error", note: read.error });
      continue;
    }
    const content = parsePcRead(read.text);
    if (content === null) {
      results.push({ path: f.path, status: "error", note: "unreadable" });
      continue;
    }
    const dateHint = f.mtime ? new Date(f.mtime).toISOString().slice(0, 10) : null;
    const r = await ingestDocument({
        origin: "pc",
        path: f.path,
        title: f.path.split("/").slice(-2).join("/"),
        content,
        project: projectFor(f.path),
        dateHint,
        fingerprint,
      });
    results.push(r);
    if (r.status === "indexed" || r.status === "error") spent++;
  }
  return { listed: files.length, results };
}

// ── Status and a plain search (the view is item 2B) ─────────────────

export async function ledgerStatus(): Promise<{
  sources: { origin: string; count: number; indexed: number; errors: number }[];
  entries: { project: string; count: number }[];
  total: number;
  lastIndexedAt: string | null;
}> {
  if (!(await ensureLedgerSchema()))
    return { sources: [], entries: [], total: 0, lastIndexedAt: null };
  const sources = (await db.execute(sql`
    SELECT origin, count(*)::int AS count,
           count(*) FILTER (WHERE sha256 <> '')::int AS indexed,
           count(*) FILTER (WHERE error IS NOT NULL)::int AS errors
    FROM ledger_sources GROUP BY origin ORDER BY origin`)) as unknown as {
    origin: string;
    count: number;
    indexed: number;
    errors: number;
  }[];
  const entries = (await db.execute(sql`
    SELECT project, count(*)::int AS count FROM ledger_entries GROUP BY project ORDER BY project`)) as unknown as {
    project: string;
    count: number;
  }[];
  const last = (await db.execute(
    sql`SELECT max(indexed_at) AS at FROM ledger_sources`
  )) as unknown as { at: Date | string | null }[];
  const at = last[0]?.at;
  return {
    sources,
    entries,
    total: entries.reduce((n, e) => n + e.count, 0),
    lastIndexedAt: at ? new Date(at).toISOString() : null,
  };
}

export interface LedgerHit {
  id: number;
  project: string;
  kind: string;
  date: string | null;
  statement: string;
  quote: string;
  link: string;
  source: string;
}

/**
 * The tsquery for a raw question. "all" demands every token (precise, and
 * what the search box uses); "any" takes a hit on any token, which is how
 * the chair widens its net when the literal phrase appears nowhere - the
 * words the Owner asks with are rarely the words the record was written in.
 */
export function ftsQuery(raw: string, mode: "all" | "any" = "all"): string {
  const tokens = raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1)
    .slice(0, 12);
  if (!tokens.length) return "";
  return tokens.map((t) => `${t}:*`).join(mode === "all" ? " & " : " | ");
}

async function runSearch(ts: string, cap: number, project?: string): Promise<LedgerHit[]> {
  return (await db.execute(sql`
    SELECT e.id, e.project, e.kind, to_char(e.date, 'YYYY-MM-DD') AS date, e.statement, e.quote, e.link,
           s.title AS source
    FROM ledger_entries e JOIN ledger_sources s ON s.id = e.source_id
    WHERE to_tsvector('english', e.statement || ' ' || e.quote) @@ to_tsquery('english', ${ts})
      ${project ? sql`AND e.project = ${project}` : sql``}
    ORDER BY e.date DESC NULLS LAST, e.id DESC
    LIMIT ${cap}`)) as unknown as LedgerHit[];
}

/** FTS over statement + quote, newest first. Reuses search.ts's tokenizer rule. */
export async function searchLedger(raw: string, limit = 20, project?: string): Promise<LedgerHit[]> {
  if (!(await ensureLedgerSchema())) return [];
  const ts = ftsQuery(raw, "all");
  if (!ts) return [];
  return runSearch(ts, Math.max(1, Math.min(100, limit)), project);
}

// ── Chair mode (a.92, item 2B) ──────────────────────────────────────

/** Records handed to the chair. Exact matches first, any-token to fill. */
export const CHAIR_CONTEXT_LIMIT = 40;
export const CHAIR_MAX_TOKENS = 1400;

/**
 * The chair's reading list: every record matching all tokens, then records
 * matching any token until the limit. s55's smoke test is the reason the
 * second tier exists: "roster view spillage" as a phrase only hits the doc
 * that names it - the 08-20 Acme decision is written under other words,
 * and the chair is what connects the two.
 */
export async function chairContext(raw: string, project?: string): Promise<LedgerHit[]> {
  const exact = await searchLedger(raw, CHAIR_CONTEXT_LIMIT, project);
  if (exact.length >= CHAIR_CONTEXT_LIMIT) return exact;
  const ts = ftsQuery(raw, "any");
  if (!ts) return exact;
  const wide = await runSearch(ts, CHAIR_CONTEXT_LIMIT, project);
  const seen = new Set(exact.map((h) => h.id));
  const out = [...exact];
  for (const h of wide) {
    if (out.length >= CHAIR_CONTEXT_LIMIT) break;
    if (!seen.has(h.id)) {
      seen.add(h.id);
      out.push(h);
    }
  }
  return out;
}

/** The numbered reading list, one record per line, as the chair sees it. */
export function formatHitsForChair(hits: LedgerHit[]): string {
  return hits
    .map(
      (h, i) =>
        `[${i + 1}] ${h.date ?? "undated"} · ${h.project} · ${h.kind} · ${h.statement}` +
        (h.quote ? `\n    quote: "${h.quote}"` : "") +
        `\n    source: ${h.source}`
    )
    .join("\n");
}

/**
 * The chair's brief. The two caveats come from the s55/s56 spot-check of
 * the extraction: dates are often the DOCUMENT's date rather than the
 * decision's, and the same decision extracted from a doc and its PC mirror
 * can appear twice in different words.
 */
export const CHAIR_SYSTEM = `You are ATLAS, chairing a review of the Owner's decision ledger. The Owner asks what they decided about something; the numbered records below are every ledger entry that matched their question. Answer them the way a good chair reports a record: what was decided, when, and whether it was later reversed or left open.

Rules:
- Ground every claim in a numbered record and cite it like [3]. Never invent a decision, a date, or a source.
- The story first: the decision, its date, any later reversal, anything still open. One short paragraph for a simple answer; a few for a history. Plain prose, no headers.
- A record's date can be the date its DOCUMENT was written, not the decision itself - when the statement names its own date, trust the statement.
- Two records that say the same thing in different words are the same decision recorded twice (the same document lives in two places); cite one, do not report a disagreement.
- kind=statement records can be session narration; lean on decision, reversal and open records for what was ruled.
- If the records do not answer the question, say so plainly and name the nearest thing they do say. Do not stretch.`;

export interface ChairAnswer {
  answer: string;
  model: string;
  hits: LedgerHit[];
}

/**
 * Chair mode: the question, answered over the matching records, in one call
 * on the primary seat (the Owner reads this - no fast tier). No council session
 * row: this is the chair reading the minutes, not a deliberation.
 */
export async function askChair(
  q: string,
  project?: string
): Promise<ChairAnswer | { error: string }> {
  if (!(await ensureLedgerSchema())) return { error: "ledger unavailable" };
  const question = q.trim().slice(0, 300);
  if (!question) return { error: "empty question" };
  const hits = await chairContext(question, project);
  if (!hits.length) return { error: "no matching records" };
  const provider = getProvider();
  if (provider.id === "stub") return { error: "no provider" };
  const { content, model } = await provider.chat(
    CHAIR_SYSTEM,
    [
      {
        role: "user",
        content: `Question: ${question}\n\nRecords:\n${formatHitsForChair(hits)}`,
      },
    ],
    { maxTokens: CHAIR_MAX_TOKENS }
  );
  return { answer: content.trim(), model, hits };
}

// ── Opening a source on the PC (a.92) ──────────────────────────────



/**
 * The command that opens an entry's source on the PC, or null when there is
 * nothing to open there (council entries open in /learning; forbidden paths
 * never open anything). `pc` entries open the file itself. `doc` entries
 * open the copy in the ledger-sources mirror folder - resolved by glob at
 * run time, so the next mirror version needs no code change.
 *
 * a.93, found by clicking the button once: the Owner's PC had NO application
 * claiming .md, so plain "open it" failed on every ledger file. The command
 * still falls back to REVEALING the file instead - which works for any file
 * type - and if the Owner ever assigns an editor to .md, the first arm starts
 * winning on its own.
 *
 * Windows port: `open` / `open -R` became Start-Process (opens with whatever
 * is registered) with an explorer.exe /select fallback (reveals it in File
 * Explorer). Same two-arm shape, same reason.
 */
export function openOnPcCommand(origin: LedgerOrigin, path: string): string | null {
  if (isForbiddenPath(path)) return null;
  const openOrReveal = (varName: string) =>
    `if (Test-Path -LiteralPath ${varName}) { ` +
    `try { Start-Process -FilePath ${varName} -ErrorAction Stop } ` +
    `catch { explorer.exe /select,${varName} } }`;

  if (origin === "pc") {
    return `$f = '${psQuote(path)}'; ${openOrReveal("$f")}`;
  }
  if (origin === "doc") {
    const rel = path.replace(/^\/+/, "").replace(/\//g, "\\");
    return (
      `$d = Get-ChildItem -LiteralPath "$HOME/${PROJECT_ROOT}/Atlas" -Directory ` +
      `-Filter '*ledger-sources*__CURRENT' -ErrorAction SilentlyContinue | Select-Object -Last 1; ` +
      `if ($d) { $f = Join-Path $d.FullName '${psQuote(rel)}'; ${openOrReveal("$f")} }`
    );
  }
  return null;
}

/** Look up an entry's source and open it on the PC through the helper. */
export async function openEntrySource(
  entryId: number
): Promise<{ ok: boolean; error?: string }> {
  if (!(await ensureLedgerSchema())) return { ok: false, error: "ledger unavailable" };
  const rows = (await db.execute(sql`
    SELECT s.origin, s.path FROM ledger_entries e JOIN ledger_sources s ON s.id = e.source_id
    WHERE e.id = ${entryId}`)) as unknown as { origin: LedgerOrigin; path: string }[];
  if (!rows[0]) return { ok: false, error: "no such entry" };
  const command = openOnPcCommand(rows[0].origin, rows[0].path);
  if (!command) return { ok: false, error: "nothing to open on the PC for this entry" };
  if (!helperConfigured()) return { ok: false, error: "helper not configured" };
  const seen = await helperLastSeen();
  if (seen === null || seen > 120)
    return { ok: false, error: `PC helper not connected (last seen ${seen ?? "never"})` };
  const r = unwrapPc(await runOnPc("shell", { command }, PC_READ_TIMEOUT_MS));
  return r.ok ? { ok: true } : { ok: false, error: r.error ?? "open failed" };
}
