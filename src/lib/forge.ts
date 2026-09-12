import { db } from "@/db";
import { sql } from "drizzle-orm";
import { getProvider } from "./providers";
import { runOnPc, helperConfigured, helperLastSeen } from "./helper";
import { unwrapPc, ensureLedgerSchema, entryHash, PROJECT_ROOT } from "./ledger";
import { textOwner } from "./messaging";

/**
 * a.103 - the Skill Forge (build queue item 4).
 *
 * ATLAS notices what the Owner keeps asking for and proposes the next skill,
 * drafted. The raw material is what item 2 built: the Ledger's index of
 * every handoff, queue and changelog, plus the Owner's own recent chat turns in
 * ATLAS. Weekly, one model call reads both and proposes 1-3 candidate
 * skills - each with the evidence (3+ verbatim quotes with their sources),
 * a one-paragraph case, and a COMPLETE draft SKILL.md in the house style
 * of the Owner's existing skills. The same call audits the existing skills
 * (read from the PC-side Claude cache through the helper): one that never
 * fires or keeps being overridden comes back as a kind:"edit" proposal.
 *
 * THE HONEST CEILING (ATLAS-MAP §6): software cannot install a skill. The
 * Approve button does everything up to the click that only the Owner can make -
 * it writes the SKILL.md to the PC, zips it into a `.skill` in
 * Atlas/skill-forge/, texts the Owner that it is ready, and logs the approval to
 * the Ledger. Nothing installs without the Owner's save click in the Claude app.
 *
 * WEEKLY without a weekly cron, the a.95 way: forgeDue() is a due-gate the
 * daily /api/reflect checks; on the six mornings nothing is due it costs
 * one query. It is also skipped on mornings the Watch digest ran, so the
 * two never fight over the route's clock.
 *
 * Everything that decides something is pure and exported: the reply parser
 * (fences, full-width punctuation, a cut array - the a.94/a.102 lessons,
 * kept), proposal validation, the slug rule, the dedupe hash, the zip
 * command builder and the due rule. The model call and the PC are edges.
 */

export type ProposalKind = "new" | "edit";
export type ProposalStatus = "proposed" | "approved" | "declined";

export const FORGE_MAX_PROPOSALS = 3;
/** A "new skill" case needs at least this many verbatim quotes. */
export const MIN_EVIDENCE_NEW = 3;
/** An edit to an existing skill can rest on one good quote. */
export const MIN_EVIDENCE_EDIT = 1;
export const FORGE_CADENCE_DAYS = 7;
/** Ledger entries handed to the model, newest first. */
export const MINE_ENTRY_LIMIT = 250;
/** the Owner's own recent chat turns handed to the model, newest first. */
export const MINE_MESSAGE_LIMIT = 200;
export const MINE_MESSAGE_DAYS = 30;
export const MINE_MESSAGE_CLIP = 240;
export const PC_SKILLS_TIMEOUT_MS = 45_000;
/**
 * a.105: 8192 was not enough. Three full drafts as JSON-escaped markdown
 * tokenize at well under two characters per token; run 2 hit the cap
 * ~11 kB in, mid-string, inside proposal one's draft. 16384 fits three
 * long drafts with room; the prompt also says to propose fewer rather
 * than truncate.
 */
export const FORGE_MAX_TOKENS = 16_384;
/** Where Approve files the .skill, relative to $HOME (the Owner's pick, s59 kickoff). */
// Derived from PROJECT_ROOT so ATLAS_PROJECTS_DIR moves this too. Hardcoding
// "Documents/Claude Projects" here meant Approve wrote the skill into a folder
// that does not exist on this machine and reported success.
export const SKILL_FORGE_DIR = `${PROJECT_ROOT}/Atlas/skill-forge`;

/**
 * The PC-side read-only cache of the account's skills (ATLAS-MAP §6) - the
 * only place ATLAS can SEE which skills exist and what they say.
 */
// Windows location of the Claude skills cache. Verified against this machine:
// %APPDATA%\\Claude\\local-agent-mode-sessions\\skills-plugin\\<id>\\<id>\\skills\\<name>\\SKILL.md
// (the macOS original lived under ~/Library/Application Support/Claude).
export const PC_SKILLS_GLOB =
  "$env:APPDATA/Claude/local-agent-mode-sessions/skills-plugin/*/*/skills/*/SKILL.md";

/** Fallback when the helper is offline: the skills known to exist at s59. */
export const KNOWN_SKILLS = [
  "preference", "check", "rate", "brief", "ring", "organize", "morning", "update", "skill-creator",
];

// ── Pure rules ──────────────────────────────────────────────────────

/** Skill names are folder names on the PC and inside the zip: keep them tame. */
export function skillSlug(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/** Dedupe key: one proposal per (kind, slug), ever - a declined idea stays declined. */
export function proposalHash(kind: string, name: string): string {
  return entryHash(`forge-${kind}`, skillSlug(name) || name);
}

export interface ForgeEvidence {
  quote: string;
  source: string;
  link?: string;
}

export interface ForgeProposal {
  kind: ProposalKind;
  name: string;
  title: string;
  case: string;
  evidence: ForgeEvidence[];
  draft: string;
}

/**
 * A draft has to BE a skill: frontmatter with a name and a trigger-rich
 * description, then a body. Anything else is prose wearing a filename.
 */
export function draftLooksLikeSkill(draft: string): boolean {
  const t = draft.trim();
  if (t.length < 400 || t.length > 24_000) return false;
  if (!t.startsWith("---")) return false;
  const end = t.indexOf("---", 3);
  if (end === -1) return false;
  const fm = t.slice(3, end);
  if (!/^\s*name:\s*\S+/m.test(fm)) return false;
  if (!/^\s*description:\s*\S+/m.test(fm)) return false;
  return t.slice(end + 3).trim().length > 200;
}

export function validProposal(p: ForgeProposal): string | null {
  if (p.kind !== "new" && p.kind !== "edit") return "kind";
  if (!skillSlug(p.name)) return "name";
  if (p.title.trim().length < 8) return "title";
  if (p.case.trim().length < 80) return "case too thin";
  const min = p.kind === "new" ? MIN_EVIDENCE_NEW : MIN_EVIDENCE_EDIT;
  const good = p.evidence.filter((e) => e.quote.trim().length >= 12 && e.source.trim().length >= 2);
  if (good.length < min) return `evidence: ${good.length} < ${min}`;
  if (!draftLooksLikeSkill(p.draft)) return "draft is not a SKILL.md";
  return null;
}

/**
 * Walk a JSON array literal and return each complete top-level {…} item as
 * its own string - a small scanner that respects strings and escapes, so a
 * reply cut mid-item still yields every item before the cut (the a.94
 * lesson, but for an array of OBJECTS WITH NESTED ARRAYS, where "close it
 * after the last brace" cannot balance).
 */
export function salvageArrayItems(text: string, startIdx: number): string[] {
  const items: string[] = [];
  let depth = 0; // 1 = inside the array itself
  let inStr = false;
  let esc = false;
  let entered = false;
  let itemStart = -1;
  for (let i = startIdx; i < text.length; i++) {
    const c = text[i];
    if (esc) { esc = false; continue; }
    if (inStr) {
      if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (!entered) {
      if (c === "[") { entered = true; depth = 1; }
      continue;
    }
    if (c === "{" || c === "[") {
      if (depth === 1 && c === "{") itemStart = i;
      depth++;
    } else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) break; // the array closed cleanly
      if (depth === 1 && itemStart !== -1 && c === "}") {
        items.push(text.slice(itemStart, i + 1));
        itemStart = -1;
      }
    }
  }
  return items;
}

/**
 * The model's reply, parsed. Tolerant of fences, prose around the object,
 * full-width comma/colon (a.102 - one U+FF0C from a model sank a complete
 * digest), and a reply cut mid-array. Strict about each proposal's shape.
 *
 * a.104: the detailed variant exists because the FIRST live run returned
 * "considered 0" and nothing anywhere said whether the model proposed
 * nothing or the parser understood nothing - the exact ambiguity the s50
 * lesson names. The run now records the raw reply and each rejection reason.
 */
export interface ParsedForgeReply {
  proposals: ForgeProposal[];
  rejected: { name: string; why: string }[];
}

export function parseForgeReply(raw: string): ForgeProposal[] {
  return parseForgeReplyDetailed(raw).proposals;
}

export function parseForgeReplyDetailed(raw: string): ParsedForgeReply {
  let text = raw.trim();
  // a.105: strip a fence only when the reply IS fenced. Run 2's reply was
  // perfect JSON that happened to carry two backtick fences INSIDE a
  // draft; the old match extracted the text between them and destroyed
  // the object before the parser ever saw it.
  const fence = text.startsWith("```") ? text.match(/```(?:json)?\s*([\s\S]*?)```/i) : null;
  if (fence) text = fence[1].trim();
  const normalized = text.replace(/，/g, ",").replace(/：/g, ":");
  const arrKey = normalized.search(/"proposals"\s*:/);
  let itemsRaw: string[] | null = null;
  const start = normalized.indexOf("{");
  if (start !== -1) {
    for (const attempt of [normalized.slice(start, normalized.lastIndexOf("}") + 1)]) {
      try {
        const obj = JSON.parse(attempt) as { proposals?: unknown };
        if (obj && Array.isArray(obj.proposals)) {
          itemsRaw = obj.proposals.map((p) => JSON.stringify(p));
          break;
        }
      } catch {
        /* fall through to the scanner */
      }
    }
  }
  if (itemsRaw === null && arrKey !== -1) {
    const bracket = normalized.indexOf("[", arrKey);
    if (bracket !== -1) itemsRaw = salvageArrayItems(normalized, bracket);
  }
  if (itemsRaw === null) {
    // No "proposals" key at all: maybe the reply is a bare array.
    const bare = normalized.indexOf("[");
    if (bare !== -1) itemsRaw = salvageArrayItems(normalized, bare);
  }
  if (!itemsRaw) return { proposals: [], rejected: [{ name: "(reply)", why: "no proposals array found" }] };
  const out: ForgeProposal[] = [];
  const rejected: { name: string; why: string }[] = [];
  for (const s of itemsRaw) {
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(s) as Record<string, unknown>;
    } catch (err) {
      rejected.push({ name: "(item)", why: "unparseable: " + (err instanceof Error ? err.message.slice(0, 120) : "?") });
      continue;
    }
    if (!o || typeof o !== "object") continue;
    const kind = o.kind === "edit" ? "edit" : o.kind === "new" ? "new" : null;
    if (!kind) {
      rejected.push({ name: String(o.name ?? "(item)").slice(0, 60), why: `kind: ${String(o.kind).slice(0, 30)}` });
      continue;
    }
    const evidence: ForgeEvidence[] = Array.isArray(o.evidence)
      ? (o.evidence as unknown[])
          .map((e) => {
            const r = (e ?? {}) as Record<string, unknown>;
            return {
              quote: typeof r.quote === "string" ? r.quote.trim().slice(0, 400) : "",
              source: typeof r.source === "string" ? r.source.trim().slice(0, 160) : "",
            };
          })
          .filter((e) => e.quote)
      : [];
    const p: ForgeProposal = {
      kind,
      name: typeof o.name === "string" ? o.name.trim().slice(0, 80) : "",
      title: typeof o.title === "string" ? o.title.trim().slice(0, 160) : "",
      case: typeof o.case === "string" ? o.case.trim().slice(0, 2400) : "",
      evidence,
      draft: typeof o.draft === "string" ? o.draft.trim() : "",
    };
    const why = validProposal(p);
    if (why === null) out.push(p);
    else rejected.push({ name: p.name || "(unnamed)", why });
    if (out.length >= FORGE_MAX_PROPOSALS) break;
  }
  return { proposals: out, rejected };
}

/** Pure: a week since the last run (or never run), measured in days. */
export function forgeDueFrom(lastRunAt: Date | string | null, now: Date = new Date()): boolean {
  if (!lastRunAt) return true;
  const age = now.getTime() - new Date(lastRunAt).getTime();
  return age >= (FORGE_CADENCE_DAYS - 0.5) * 24 * 60 * 60 * 1000;
}

/**
 * The one command the PC runs to list what the account's skills SAY -
 * name + description live in the first ~1200 bytes of each SKILL.md.
 */
export function pcSkillsCommand(): string {
  // Same output contract as the POSIX original: "== <path>" then the first
  // ~1200 characters of each SKILL.md, capped at 24000 overall so one giant
  // skill cannot crowd out the rest.
  return (
    `$out = New-Object System.Text.StringBuilder; ` +
    `Get-ChildItem -Path "${PC_SKILLS_GLOB}" -File -ErrorAction SilentlyContinue | ForEach-Object { ` +
    `if ($out.Length -lt 24000) { ` +
    `[void]$out.AppendLine("== $($_.FullName)"); ` +
    `$t = Get-Content -LiteralPath $_.FullName -Raw -Encoding UTF8 -ErrorAction SilentlyContinue; ` +
    `if ($t) { [void]$out.AppendLine($t.Substring(0, [Math]::Min(1200, $t.Length))) } } }; ` +
    `$s = $out.ToString(); Write-Output $s.Substring(0, [Math]::Min(24000, $s.Length))`
  );
}

/** Shell that zips the written folder into `<slug>.skill` next to it. */
export function zipSkillCommand(home: string, slug: string): string {
  // `zip` is not present on a stock Windows box; Compress-Archive is built in.
  // It only writes .zip, so the archive is produced and then renamed to the
  // .skill extension the installer expects. -Force makes a re-run idempotent.
  const dir = `${home}/${SKILL_FORGE_DIR}`;
  return (
    `$dir = '${String(dir).replace(/'/g, "''")}'; $slug = '${String(slug).replace(/'/g, "''")}'; ` +
    `$zip = Join-Path $dir "$slug.zip"; $skill = Join-Path $dir "$slug.skill"; ` +
    `if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }; ` +
    `Compress-Archive -Path (Join-Path $dir $slug) -DestinationPath $zip -Force; ` +
    `Move-Item -LiteralPath $zip -Destination $skill -Force; ` +
    `Write-Output "FORGE_ZIP_OK $skill"`
  );
}

export interface ForgeMaterial {
  ledger: { id: number; project: string; kind: string; date: string | null; statement: string; link: string }[];
  messages: { id: number; at: string; content: string }[];
  skills: string; // raw inventory text, or a note that it was unavailable
}

export function buildForgeQuestion(m: ForgeMaterial): string {
  const ledgerLines = m.ledger
    .map((e) => `L${e.id} [${e.project}${e.date ? " " + e.date : ""}, ${e.kind}] ${e.statement}`)
    .join("\n");
  const msgLines = m.messages
    .map((x) => `M${x.id} [${x.at.slice(0, 10)}] ${x.content.replace(/\s+/g, " ").slice(0, MINE_MESSAGE_CLIP)}`)
    .join("\n");
  return (
    `<ledger>\n${ledgerLines || "(no ledger entries)"}\n</ledger>\n\n` +
    `<owner-recent-messages>\n${msgLines || "(none)"}\n</owner-recent-messages>\n\n` +
    `<existing-skills>\n${m.skills}\n</existing-skills>`
  );
}

export const FORGE_SYSTEM = `You are the Skill Forge module of ATLAS, the Owner's personal AI. The Owner runs their own work and projects (read the profile in memory for specifics) and works with Claude through reusable "skills" - instruction files that load when a matching task appears. You read their working record and propose the next skill worth having, drafted and ready.

You receive three blocks: <ledger> (indexed decisions and statements from their handoffs, queues and changelogs - each line starts with an id like L123), <owner-recent-messages> (their own recent chat turns in ATLAS - ids like M456), and <existing-skills> (the SKILL.md frontmatter of every skill they already has).

Look for REPEATED REQUEST SHAPES: the same verb and artifact asked for again and again, the same correction the Owner has had to make twice, the same multi-step ritual a session re-derives every time. Also AUDIT the existing skills against the record: one that plainly never fires, or that the Owner keeps overriding, deserves an edit.

Return ONLY a JSON object:
{"proposals":[{"kind":"new|edit","name":"short-slug-name","title":"one plain line","case":"one paragraph: the pattern you saw, why a skill fixes it, what it saves the Owner","evidence":[{"quote":"VERBATIM text copied from a ledger line or message","source":"the id it came from, e.g. L123 or M456"}],"draft":"the COMPLETE SKILL.md text"}]}

Rules:
- 0 to ${FORGE_MAX_PROPOSALS} proposals. Zero is a valid answer; never invent a pattern to fill the quota. Order by strength of evidence.
- kind "new" needs at least ${MIN_EVIDENCE_NEW} evidence quotes from at least 2 different sources; "edit" (name must be an existing skill) needs at least ${MIN_EVIDENCE_EDIT}. Quotes are copied EXACTLY from the material, source is the L/M id alone.
- Never propose a skill that duplicates an existing one - improve it with kind "edit" instead.
- The draft is a complete SKILL.md in the house style of the existing skills: YAML frontmatter with "name:" (the slug) and a long, trigger-rich "description:" (when to load it, the words the Owner actually uses), then markdown sections with bold rules. Written TO Claude, second person, concrete, no filler. 60-200 lines.
- The draft must be self-contained: a Claude session that has only this file should do the thing right.
- Never include secrets, passcodes, tokens or connection strings.
- Escape the draft correctly for JSON (\\n for newlines).
- The reply must be COMPLETE, closed JSON. If three full drafts will not fit, propose two, or one - a complete pair beats a truncated trio.`;

// ── Schema ──────────────────────────────────────────────────────────

let schemaReady: Promise<boolean> | null = null;

export function ensureForgeSchema(): Promise<boolean> {
  if (!schemaReady) {
    schemaReady = (async () => {
      try {
        await db.execute(sql`CREATE TABLE IF NOT EXISTS forge_runs (
          id serial PRIMARY KEY,
          started_at timestamptz NOT NULL DEFAULT now(),
          finished_at timestamptz,
          proposals int NOT NULL DEFAULT 0,
          considered int NOT NULL DEFAULT 0,
          model text,
          error text
        )`);
        // a.104: the first live run said "considered 0" and nothing recorded
        // whether the model proposed nothing or the parser understood
        // nothing. The raw reply and the per-item rejection reasons now
        // live on the run row, so that question is one query, not a rerun.
        await db.execute(sql`ALTER TABLE forge_runs ADD COLUMN IF NOT EXISTS raw text`);
        await db.execute(sql`ALTER TABLE forge_runs ADD COLUMN IF NOT EXISTS notes jsonb`);
        await db.execute(sql`CREATE TABLE IF NOT EXISTS forge_proposals (
          id serial PRIMARY KEY,
          run_id int REFERENCES forge_runs(id) ON DELETE SET NULL,
          kind text NOT NULL,
          name text NOT NULL,
          title text NOT NULL,
          case_text text NOT NULL DEFAULT '',
          evidence jsonb NOT NULL DEFAULT '[]',
          draft text NOT NULL DEFAULT '',
          status text NOT NULL DEFAULT 'proposed',
          skill_path text,
          hash text NOT NULL UNIQUE,
          created_at timestamptz NOT NULL DEFAULT now(),
          decided_at timestamptz
        )`);
        return true;
      } catch (err) {
        console.error("forge: schema bootstrap failed", err);
        schemaReady = null;
        return false;
      }
    })();
  }
  return schemaReady;
}

// ── The weekly pass ─────────────────────────────────────────────────

async function gatherMaterial(): Promise<ForgeMaterial> {
  await ensureLedgerSchema();
  let ledger: ForgeMaterial["ledger"] = [];
  try {
    ledger = (await db.execute(sql`
      SELECT id, project, kind, date::text AS date, statement, link
      FROM ledger_entries ORDER BY created_at DESC LIMIT ${MINE_ENTRY_LIMIT}
    `)) as unknown as ForgeMaterial["ledger"];
  } catch (err) {
    console.error("forge: ledger read failed", err);
  }
  let messages: ForgeMaterial["messages"] = [];
  try {
    messages = (await db.execute(sql`
      SELECT m.id, m.created_at::text AS at, m.content
      FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE m.role = 'user' AND c.is_temporary = false
        AND length(m.content) >= 12
        AND m.created_at > now() - make_interval(days => ${MINE_MESSAGE_DAYS})
      ORDER BY m.created_at DESC LIMIT ${MINE_MESSAGE_LIMIT}
    `)) as unknown as ForgeMaterial["messages"];
  } catch (err) {
    console.error("forge: messages read failed", err);
  }
  let skills = `(the PC was unreachable; known skills: ${KNOWN_SKILLS.join(", ")})`;
  if (helperConfigured()) {
    const seen = await helperLastSeen();
    if (seen !== null && seen <= 120) {
      const r = unwrapPc(await runOnPc("shell", { command: pcSkillsCommand() }, PC_SKILLS_TIMEOUT_MS));
      if (r.ok && r.text.trim()) skills = r.text.slice(0, 24_000);
    }
  }
  return { ledger, messages, skills };
}

export interface ForgeRunResult {
  runId: number | null;
  proposed: number;
  considered: number;
  skipped: { name: string; why: string }[];
  error?: string;
  ms: number;
}

export async function runForge(): Promise<ForgeRunResult> {
  const t0 = Date.now();
  if (!(await ensureForgeSchema()))
    return { runId: null, proposed: 0, considered: 0, skipped: [], error: "schema", ms: 0 };
  const runRows = (await db.execute(
    sql`INSERT INTO forge_runs DEFAULT VALUES RETURNING id`
  )) as unknown as { id: number }[];
  const runId = runRows[0]?.id ?? null;
  const fail = async (error: string): Promise<ForgeRunResult> => {
    if (runId)
      await db.execute(
        sql`UPDATE forge_runs SET finished_at = now(), error = ${error} WHERE id = ${runId}`
      );
    return { runId, proposed: 0, considered: 0, skipped: [], error, ms: Date.now() - t0 };
  };
  const provider = getProvider();
  if (provider.id === "stub") return fail("no provider");
  const material = await gatherMaterial();
  if (!material.ledger.length && !material.messages.length) return fail("no material");
  let reply: { content: string; model: string };
  try {
    reply = await provider.chat(
      FORGE_SYSTEM,
      [{ role: "user", content: buildForgeQuestion(material) }],
      { maxTokens: FORGE_MAX_TOKENS }
    );
  } catch (err) {
    return fail(err instanceof Error ? err.message : "model call failed");
  }
  const parsed = parseForgeReplyDetailed(reply.content);
  const proposals = parsed.proposals;
  await db.execute(sql`
    UPDATE forge_runs SET raw = ${reply.content.slice(0, 30_000)},
      notes = ${JSON.stringify(parsed.rejected)} WHERE id = ${runId}
  `);
  // Resolve evidence ids to links the view can open.
  const ledgerById = new Map(material.ledger.map((e) => [`L${e.id}`, e]));
  const skipped: { name: string; why: string }[] = [];
  let inserted = 0;
  for (const p of proposals) {
    const hash = proposalHash(p.kind, p.name);
    const evidence = p.evidence.map((e) => {
      const hit = ledgerById.get(e.source.toUpperCase());
      return hit ? { ...e, link: hit.link || "/ledger" } : e;
    });
    const rows = (await db.execute(sql`
      INSERT INTO forge_proposals (run_id, kind, name, title, case_text, evidence, draft, hash)
      VALUES (${runId}, ${p.kind}, ${skillSlug(p.name)}, ${p.title}, ${p.case},
              ${JSON.stringify(evidence)}, ${p.draft}, ${hash})
      ON CONFLICT (hash) DO NOTHING RETURNING id
    `)) as unknown as { id: number }[];
    if (rows.length) inserted++;
    else skipped.push({ name: p.name, why: "already proposed once" });
  }
  const considered = proposals.length + parsed.rejected.length;
  await db.execute(sql`
    UPDATE forge_runs SET finished_at = now(), proposals = ${inserted},
      considered = ${considered}, model = ${reply.model} WHERE id = ${runId}
  `);
  for (const r of parsed.rejected) skipped.push(r);
  return { runId, proposed: inserted, considered, skipped, ms: Date.now() - t0 };
}

/** The reflect due-gate: a week since the last completed run. */
export async function forgeDue(): Promise<boolean> {
  if (!(await ensureForgeSchema())) return false;
  const rows = (await db.execute(sql`
    SELECT started_at::text AS at FROM forge_runs WHERE error IS NULL
    ORDER BY started_at DESC LIMIT 1
  `)) as unknown as { at: string }[];
  return forgeDueFrom(rows[0]?.at ?? null);
}

/** a.104: the last run, raw reply included - "considered 0" must be explainable. */
export async function lastRun(): Promise<Record<string, unknown> | null> {
  if (!(await ensureForgeSchema())) return null;
  const rows = (await db.execute(sql`
    SELECT id, started_at::text AS started_at, finished_at::text AS finished_at,
           proposals, considered, model, error, notes, raw
    FROM forge_runs ORDER BY started_at DESC LIMIT 1
  `)) as unknown as Record<string, unknown>[];
  return rows[0] ?? null;
}

// ── Proposals: list and decide ──────────────────────────────────────

export interface StoredProposal {
  id: number;
  kind: ProposalKind;
  name: string;
  title: string;
  caseText: string;
  evidence: ForgeEvidence[];
  draft: string;
  status: ProposalStatus;
  skillPath: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export async function listProposals(limit = 30): Promise<StoredProposal[]> {
  if (!(await ensureForgeSchema())) return [];
  const rows = (await db.execute(sql`
    SELECT id, kind, name, title, case_text, evidence, draft, status, skill_path,
           created_at::text AS created_at, decided_at::text AS decided_at
    FROM forge_proposals
    ORDER BY (status = 'proposed') DESC, created_at DESC LIMIT ${limit}
  `)) as unknown as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id as number,
    kind: r.kind as ProposalKind,
    name: r.name as string,
    title: r.title as string,
    caseText: (r.case_text as string) ?? "",
    evidence: Array.isArray(r.evidence) ? (r.evidence as ForgeEvidence[]) : [],
    draft: (r.draft as string) ?? "",
    status: r.status as ProposalStatus,
    skillPath: (r.skill_path as string | null) ?? null,
    createdAt: r.created_at as string,
    decidedAt: (r.decided_at as string | null) ?? null,
  }));
}

export async function updateDraft(id: number, draft: string): Promise<boolean> {
  if (!draftLooksLikeSkill(draft)) return false;
  if (!(await ensureForgeSchema())) return false;
  await db.execute(sql`
    UPDATE forge_proposals SET draft = ${draft.trim()} WHERE id = ${id} AND status = 'proposed'
  `);
  return true;
}

export async function declineProposal(id: number): Promise<boolean> {
  if (!(await ensureForgeSchema())) return false;
  await db.execute(sql`
    UPDATE forge_proposals SET status = 'declined', decided_at = now()
    WHERE id = ${id} AND status = 'proposed'
  `);
  return true;
}

async function logApprovalToLedger(p: StoredProposal, skillPath: string): Promise<void> {
  try {
    if (!(await ensureLedgerSchema())) return;
    const src = (await db.execute(sql`
      INSERT INTO ledger_sources (origin, project, path, title, indexed_at)
      VALUES ('doc', 'Atlas', 'forge:approvals', 'Skill Forge approvals', now())
      ON CONFLICT (path) DO UPDATE SET updated_at = now(), indexed_at = now()
      RETURNING id
    `)) as unknown as { id: number }[];
    const sourceId = src[0]?.id;
    if (!sourceId) return;
    const today = new Date().toISOString().slice(0, 10);
    const statement =
      `the Owner approved the forged skill "${p.name}" (${p.kind === "new" ? "new skill" : "edit to an existing skill"}); ` +
      `the .skill file was written to ${skillPath}.`;
    await db.execute(sql`
      INSERT INTO ledger_entries (source_id, project, kind, date, statement, quote, link, hash)
      VALUES (${sourceId}, 'Atlas', 'decision', ${today}, ${statement}, ${p.title.slice(0, 200)}, '/forge',
              ${entryHash("Atlas", statement)})
      ON CONFLICT (hash) DO NOTHING
    `);
    await db.execute(
      sql`UPDATE ledger_sources SET entries = entries + 1 WHERE id = ${sourceId}`
    );
  } catch (err) {
    console.error("forge: ledger log failed", err);
  }
}

export interface ApproveResult {
  ok: boolean;
  skillPath?: string;
  rang?: boolean;
  error?: string;
}

/**
 * Approve = everything short of the install click. Requires the PC:
 * write the SKILL.md, zip it to `<slug>.skill`, text the Owner, log the Ledger
 * entry. If any PC step fails the proposal STAYS proposed - a proposal
 * marked approved with no .skill on disk would be a lie with a timestamp.
 */
export async function approveProposal(id: number): Promise<ApproveResult> {
  if (!(await ensureForgeSchema())) return { ok: false, error: "schema" };
  const all = await listProposals(200);
  const p = all.find((x) => x.id === id);
  if (!p) return { ok: false, error: "no such proposal" };
  if (p.status !== "proposed") return { ok: false, error: `already ${p.status}` };
  if (!helperConfigured()) return { ok: false, error: "PC helper not configured" };
  const seen = await helperLastSeen();
  if (seen === null || seen > 120)
    return { ok: false, error: `PC helper not connected (last seen ${seen ?? "never"})` };

  const home = unwrapPc(await runOnPc("shell", { command: "Write-Output $HOME" }, 20_000));
  const homeDir = home.ok ? home.text.trim().split("\n").pop()?.trim() ?? "" : "";
  // Windows home is "C:\\Users\\name", which does NOT start with "/" - the POSIX
  // check here rejected every valid Windows path and failed the whole forge.
  if (!/^([A-Za-z]:[\\/]|\\\\|\/)/.test(homeDir))
    return { ok: false, error: "could not resolve $HOME on the PC" };

  const slug = skillSlug(p.name);
  const dir = `${homeDir}/${SKILL_FORGE_DIR}`;
  const mk = unwrapPc(
    await runOnPc("shell", {
      command:
        `New-Item -ItemType Directory -Force -Path '${`${dir}/${slug}`.replace(/'/g, "''")}' | Out-Null; ` +
        `Write-Output FORGE_DIR_OK`,
    }, 20_000)
  );
  if (!mk.ok || !mk.text.includes("FORGE_DIR_OK"))
    return { ok: false, error: mk.error ?? "mkdir failed" };

  const write = unwrapPc(
    await runOnPc("fs.write", { path: `${dir}/${slug}/SKILL.md`, content: p.draft }, 30_000)
  );
  if (!write.ok) return { ok: false, error: write.error ?? "write failed" };

  const zip = unwrapPc(await runOnPc("shell", { command: zipSkillCommand(homeDir, slug) }, 30_000));
  if (!zip.ok || !zip.text.includes("FORGE_ZIP_OK"))
    return { ok: false, error: zip.error ?? "zip failed" };
  const skillPath = `${dir}/${slug}.skill`;

  await db.execute(sql`
    UPDATE forge_proposals SET status = 'approved', decided_at = now(), skill_path = ${skillPath}
    WHERE id = ${id}
  `);
  await logApprovalToLedger(p, skillPath);
  let rang = false;
  try {
    const r = await textOwner(
      `ATLAS forged "${slug}" — the .skill file is ready in Atlas/skill-forge. One save click in the Claude app installs it.`,
      "forge"
    );
    rang = r.status === "sent" || r.status === "queued";
  } catch (err) {
    console.error("forge: ring failed", err);
  }
  return { ok: true, skillPath, rang };
}

// ── Status ──────────────────────────────────────────────────────────

export async function forgeStatus(): Promise<{
  proposed: number;
  approved: number;
  declined: number;
  lastRunAt: string | null;
  lastRunError: string | null;
  due: boolean;
  helper: boolean;
}> {
  const ok = await ensureForgeSchema();
  if (!ok)
    return { proposed: 0, approved: 0, declined: 0, lastRunAt: null, lastRunError: null, due: false, helper: false };
  const counts = (await db.execute(sql`
    SELECT status, count(*)::int AS n FROM forge_proposals GROUP BY status
  `)) as unknown as { status: string; n: number }[];
  const by = new Map(counts.map((c) => [c.status, c.n]));
  const last = (await db.execute(sql`
    SELECT started_at::text AS at, error FROM forge_runs ORDER BY started_at DESC LIMIT 1
  `)) as unknown as { at: string; error: string | null }[];
  const seen = helperConfigured() ? await helperLastSeen() : null;
  return {
    proposed: by.get("proposed") ?? 0,
    approved: by.get("approved") ?? 0,
    declined: by.get("declined") ?? 0,
    lastRunAt: last[0]?.at ?? null,
    lastRunError: last[0]?.error ?? null,
    due: await forgeDue(),
    helper: seen !== null && seen <= 120,
  };
}
