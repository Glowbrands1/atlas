import Anthropic from "@anthropic-ai/sdk";
import { db } from "@/db";
import { sql } from "drizzle-orm";
import { deliberate } from "./council";
import { withBudget } from "./resilience";
import { ANTHROPIC_FAST_MODEL, ANTHROPIC_TIMEOUT_MS } from "./providers";
import { queueMessage, OWNER_EMAIL } from "./messaging";
import { centralDateStr } from "./dates";
import { parseNotable, type WatchItem } from "./watch";
import { ATLAS_ORIGIN } from "./sites";

/**
 * a.99 - Watch, part B: the digest (build queue item 3B).
 *
 * Part A (watch.ts) collects the week's best design work. This file turns
 * a week of collected items into the thing the Owner actually asked for: five
 * things worth stealing, each with a picture, a link, and one line on how
 * it would look on the one surface they own (ATLAS itself,
 * ATLAS). The COUNCIL writes it - five outside seats debate which five,
 * ATLAS chairs and closes in the Owner's voice, and the Devil's Advocate attacks
 * the finished pick list (item 7's wiring: the DA phase now runs on a
 * digest, not just on chat questions). The digest is stored, shown on
 * /watch, and emailed to the Owner - a standing instruction, so it sends without
 * a gate click; the recipient is the Owner themselves.
 *
 * THE VISION PASS (the s57 handoff's first open item). The a.97 "why"
 * lines were written from og:description alone, and on external-homepage
 * sources they drift toward marketing copy - the model reads "Webflow now
 * sells CMS and AI search" because that is what the page SAYS, while the
 * craft is what the page LOOKS like. So before the council sits, the
 * candidates' thumbnails are read by the fast tier with the image in the
 * call: one line per item on what the screenshot actually shows. Images
 * are fetched here (not by the vendor) so a dead or oversized thumbnail
 * skips that item instead of failing the batch.
 *
 * WEEKLY without a weekly cron, again: digestDue() is a due-gate the daily
 * /api/reflect calls (08:00 UTC - lighter than the pulse, and the morning
 * after the pulse's Sunday collection). Due = a collector pass newer than
 * the last digest AND at least MIN_PICKS fresh items to pick from, so a
 * failed run cannot make reflect error every morning on stale candidates.
 *
 * Everything that decides something is pure and exported: the candidate
 * ranking, the council question, the reply parser, the email HTML, the
 * due rule. None of it needs Postgres or a key.
 */

export const DIGEST_PICKS = 5;
export const MIN_PICKS = 3;
/** Items the council sees. More is noise; fewer misses whole categories. */
export const CANDIDATE_LIMIT = 40;
/** No source may fill the table - Awwwards alone found 30 items in a.97. */
export const CANDIDATE_PER_SOURCE = 4;
export const CANDIDATE_WINDOW_DAYS = 8;
/** Vision: images per model call, and calls per digest. */
export const VISION_BATCH = 6;
export const VISION_CALLS_MAX = 8;
export const VISION_IMAGE_MAX_BYTES = 3_500_000;
export const VISION_FETCH_TIMEOUT_MS = 8_000;
export const VISION_FETCH_CONCURRENCY = 4;
/** a.100: model calls in flight. Seven sequential calls cost the first
 *  live run ~90 s and starved the council of its budget. */
export const VISION_MODEL_CONCURRENCY = 3;
/** The whole build must fit inside reflect's 300 s alongside its other
 *  work. a.102: reflect runs the digest FIRST on due mornings (Mondays)
 *  and gives it 200 s - session 39 showed vision + five positions + a
 *  4096-token synthesis + DA lands around 130-160 s, and 150 s lost the
 *  race twice. A manual {op:"digest"} gets 240 s (the route is alone in
 *  its own 300 s). */
export const DIGEST_DEADLINE_MS = 200_000;
export const DIGEST_DEADLINE_ROUTE_MS = 240_000;

// ── Candidates ──────────────────────────────────────────────────────

export type Candidate = Pick<
  WatchItem,
  "id" | "source" | "category" | "title" | "url" | "image" | "summary" | "notable"
> & { craft?: string };

/**
 * Which of the window's items get a seat at the table. Input is newest
 * first; kept that way, but items WITH a thumbnail outrank items without
 * one (the picture is the craft - a pick the Owner cannot see is half a pick),
 * and no source may take more than its cap.
 */
export function rankCandidates(
  items: Candidate[],
  opts: { limit?: number; perSource?: number } = {}
): Candidate[] {
  const limit = opts.limit ?? CANDIDATE_LIMIT;
  const perSource = opts.perSource ?? CANDIDATE_PER_SOURCE;
  const bySource = new Map<string, number>();
  const out: Candidate[] = [];
  for (const withImage of [true, false]) {
    for (const it of items) {
      if (out.length >= limit) break;
      if (Boolean(it.image) !== withImage) continue;
      const n = bySource.get(it.source) ?? 0;
      if (n >= perSource) continue;
      bySource.set(it.source, n + 1);
      out.push(it);
    }
  }
  return out;
}

// ── The vision pass ─────────────────────────────────────────────────

export const VISION_SYSTEM = `You are the Watch module of ATLAS, the Owner's personal AI. The Owner has a day job and studies, and the one web surface they own is ATLAS itself. You are looking at screenshots of this week's collected design work. For each numbered image, write ONE line on what the screenshot actually shows as CRAFT: the layout, the type choices, the colour decisions, the composition, the way photography is used - the specific move worth stealing. Ignore what the page is selling; describe what it looks like. If an image is unreadable, say so plainly.

Return a JSON array, nothing else: [{"n": <image number>, "why": "<one line, under 30 words, concrete, no hype>"}].`;

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

/** Fetch one thumbnail as base64, or null when it cannot be used. */
export async function fetchImage(
  url: string,
  timeoutMs = VISION_FETCH_TIMEOUT_MS
): Promise<{ mediaType: string; data: string } | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: "follow",
      headers: { accept: "image/*" },
    });
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!IMAGE_TYPES.has(type)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > VISION_IMAGE_MAX_BYTES) return null;
    return { mediaType: type, data: buf.toString("base64") };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function pool<T>(items: T[], concurrency: number, fn: (t: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  });
  await Promise.all(workers);
}

/**
 * Read the candidates' thumbnails and write a `craft` line onto each item
 * that has a readable image. Anthropic only (the one key with vision on
 * its fast tier); with no key, or past the deadline, this pass is skipped
 * and the digest runs on the a.97 text lines alone.
 */
export async function visionReads(
  candidates: Candidate[],
  pastDeadline: () => boolean = () => false
): Promise<{ read: number; calls: number }> {
  if (!process.env.ANTHROPIC_API_KEY) return { read: 0, calls: 0 };
  const withImage = candidates.filter((c) => c.image);
  if (!withImage.length) return { read: 0, calls: 0 };

  const fetched: { cand: Candidate; mediaType: string; data: string }[] = [];
  await pool(withImage, VISION_FETCH_CONCURRENCY, async (cand) => {
    if (pastDeadline() || fetched.length >= VISION_BATCH * VISION_CALLS_MAX) return;
    const img = await fetchImage(cand.image!);
    if (img) fetched.push({ cand, ...img });
  });
  if (!fetched.length) return { read: 0, calls: 0 };

  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: ANTHROPIC_TIMEOUT_MS });
  let read = 0;
  let calls = 0;
  const batches: (typeof fetched)[] = [];
  for (let start = 0; start < fetched.length && batches.length < VISION_CALLS_MAX; start += VISION_BATCH)
    batches.push(fetched.slice(start, start + VISION_BATCH));
  // a.100: batches run three in flight - seven sequential calls cost the
  // first live run ~90 s of a 150 s budget before the council ever sat.
  await pool(batches, VISION_MODEL_CONCURRENCY, async (batch) => {
    if (pastDeadline()) return;
    const content: Anthropic.ContentBlockParam[] = [];
    batch.forEach((b, i) => {
      content.push({ type: "text", text: `Image ${i + 1}: ${b.cand.source} · ${b.cand.title}` });
      content.push({
        type: "image",
        source: { type: "base64", media_type: b.mediaType as "image/jpeg", data: b.data },
      });
    });
    try {
      const res = await client.messages.create({
        model: ANTHROPIC_FAST_MODEL,
        max_tokens: 1024,
        system: VISION_SYSTEM,
        messages: [{ role: "user", content }],
      });
      calls++;
      const text = res.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      const lines = parseNotable(text);
      batch.forEach((b, i) => {
        const why = lines.get(i + 1);
        if (why) {
          b.cand.craft = why;
          read++;
        }
      });
    } catch (err) {
      calls++;
      console.error("watchdigest: vision call failed", err);
    }
  });
  return { read, calls };
}

// ── The council's question, and its answer ──────────────────────────

export const DIGEST_SYSTEM = `You are ATLAS, the Owner's personal AI, and this session picks their weekly design digest. The Owner has a day job and studies, and the one web surface they own is ATLAS itself. The digest is craft intelligence: from the week's collected items below, the FIVE most worth stealing from - a layout, a type pairing, a transition, a colour system, a strong visual move - for someone improving one app they use daily rather than shipping client sites.

Each item carries its source, link, a text "why" line, and for most a CRAFT line written from the actual screenshot - trust the craft line over the text one, which can echo marketing copy.

Judge like a working designer: prefer moves the Owner can actually reuse over spectacle, spread the five across categories when quality allows (never two near-identical picks), and drop anything whose appeal is the product rather than the design.

THE FINAL ANSWER MUST BE EXACTLY ONE JSON OBJECT, no prose before or after it, in the Owner's own voice - plain, direct, concrete, first person, no hype, no exclamation marks:
{"title": "<a short title for this week's digest>", "intro": "<two or three sentences: the week's read - what the strong work had in common, in the Owner's voice>", "picks": [{"n": <item number>, "why": "<one or two sentences: the specific move worth stealing, in the Owner's voice>", "apply": "<ONE line: how this would look on ATLAS itself - the one surface they own>"}]}
Exactly ${DIGEST_PICKS} picks, best first.`;

export function buildDigestQuestion(candidates: Candidate[]): string {
  const lines = candidates.map((c, i) => {
    const parts = [
      `[${i + 1}] ${c.source} (${c.category}) · ${c.title}`,
      `    ${c.url}`,
    ];
    if (c.craft) parts.push(`    craft: ${c.craft}`);
    if (c.notable) parts.push(`    text: ${c.notable}`);
    if (!c.craft && !c.notable && c.summary) parts.push(`    ${c.summary.slice(0, 200)}`);
    if (!c.image) parts.push(`    (no thumbnail)`);
    return parts.join("\n");
  });
  return `This week's collected items:\n\n${lines.join("\n")}\n\nPick the ${DIGEST_PICKS} for the Owner's digest.`;
}

export interface DigestPick {
  itemId: number;
  title: string;
  url: string;
  image: string | null;
  source: string;
  category: string;
  why: string;
  apply: string;
}

export interface ParsedDigest {
  title: string;
  intro: string;
  picks: { n: number; why: string; apply: string }[];
}

/**
 * The council's closing answer, parsed. Tolerant of fences, prose around
 * the object, the council footer, and a reply cut mid-array (the a.94
 * lesson, kept). Returns null when fewer than MIN_PICKS valid picks
 * survive - the caller falls back rather than shipping a two-item digest.
 */
export function parseDigestReply(raw: string, maxN: number): ParsedDigest | null {
  let text = raw.trim();
  // a.105 (found live in the Forge, latent here): strip a fence only when
  // the reply IS fenced - backticks inside the JSON's own strings must not
  // trigger the extraction, or the object is destroyed before parsing.
  const fence = text.startsWith("```") ? text.match(/```(?:json)?\s*([\s\S]*?)```/i) : null;
  if (fence) text = fence[1].trim();
  // The council stamps "\n\n—\n*council · …*" after the answer.
  const foot = text.indexOf("\n—\n");
  if (foot !== -1) text = text.slice(0, foot);
  const start = text.indexOf("{");
  if (start === -1) return null;
  const lastBrace = text.lastIndexOf("}");
  if (lastBrace <= start) return null;
  const body = text.slice(start, lastBrace + 1);
  // a.102: session 39's synthesis carried ONE full-width comma (U+FF0C)
  // between two JSON fields - a single CJK character from the model, and
  // JSON.parse refused the whole digest. Normalising full-width comma and
  // colon is safe here: in prose they read as their ASCII halves.
  const normalized = body.replace(/，/g, ",").replace(/：/g, ":");
  let obj: unknown = null;
  for (const attempt of [body, normalized, normalized + "]}", normalized + "}"]) {
    try {
      obj = JSON.parse(attempt);
      break;
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;
  const title = typeof o.title === "string" ? o.title.trim().slice(0, 140) : "";
  const intro = typeof o.intro === "string" ? o.intro.trim().slice(0, 800) : "";
  if (!Array.isArray(o.picks)) return null;
  const seen = new Set<number>();
  const picks: ParsedDigest["picks"] = [];
  for (const p of o.picks) {
    if (!p || typeof p !== "object") continue;
    const r = p as Record<string, unknown>;
    const n = typeof r.n === "number" ? r.n : Number(r.n);
    const why = typeof r.why === "string" ? r.why.trim() : "";
    const apply = typeof r.apply === "string" ? r.apply.trim() : "";
    if (!Number.isInteger(n) || n < 1 || n > maxN || seen.has(n)) continue;
    if (why.length < 8) continue;
    seen.add(n);
    picks.push({ n, why: why.slice(0, 500), apply: apply.slice(0, 300) });
    if (picks.length === DIGEST_PICKS) break;
  }
  if (picks.length < MIN_PICKS) return null;
  return { title: title || "This week's Watch", intro, picks };
}

// ── The due rule ────────────────────────────────────────────────────

/** Pure: a collector pass newer than the last digest, with items to show. */
export function isDigestDue(
  lastRunAt: Date | string | null,
  lastDigestAt: Date | string | null,
  freshItems: number
): boolean {
  if (!lastRunAt) return false;
  if (freshItems < DIGEST_PICKS) return false;
  if (!lastDigestAt) return true;
  return new Date(lastDigestAt).getTime() < new Date(lastRunAt).getTime();
}

// ── The email ───────────────────────────────────────────────────────

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const ORIGIN = ATLAS_ORIGIN;

/** A plain, self-contained HTML email. Gmail proxies remote images, so the
 *  thumbnails render as long as the URLs are absolute - which they are. */
export function digestHtml(d: { title: string; intro: string; picks: DigestPick[]; weekOf: string }): string {
  const picks = d.picks
    .map(
      (p, i) => `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 28px">
      <tr><td>
        ${p.image ? `<a href="${escapeHtml(p.url)}"><img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.title)}" width="560" style="width:100%;max-width:560px;border-radius:8px;display:block" /></a>` : ""}
        <p style="margin:12px 0 2px;font-size:12px;color:#8b8b93">${i + 1} · ${escapeHtml(p.source)}</p>
        <p style="margin:0 0 6px;font-size:17px;font-weight:600"><a href="${escapeHtml(p.url)}" style="color:#111114;text-decoration:none">${escapeHtml(p.title)}</a></p>
        <p style="margin:0 0 6px;font-size:14px;line-height:1.5;color:#3a3a40">${escapeHtml(p.why)}</p>
        ${p.apply ? `<p style="margin:0;font-size:13px;line-height:1.5;color:#6b6b73"><em>${escapeHtml(p.apply)}</em></p>` : ""}
      </td></tr>
    </table>`
    )
    .join("\n");
  return `<!doctype html>
<html><body style="margin:0;padding:0;background:#f6f6f7">
  <div style="max-width:600px;margin:0 auto;padding:28px 20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#111114">
    <p style="margin:0 0 4px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#8b8b93">ATLAS · Watch · week of ${escapeHtml(d.weekOf)}</p>
    <h1 style="margin:0 0 10px;font-size:22px;line-height:1.3">${escapeHtml(d.title)}</h1>
    ${d.intro ? `<p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#3a3a40">${escapeHtml(d.intro)}</p>` : ""}
    ${picks}
    <p style="margin:24px 0 0;font-size:12px;color:#8b8b93">Saved picks and the archive live at <a href="${ORIGIN}/watch" style="color:#5b5bd6">${ORIGIN.replace("https://", "")}/watch</a>.</p>
  </div>
</body></html>`;
}

export function digestText(d: { title: string; intro: string; picks: DigestPick[]; weekOf: string }): string {
  const picks = d.picks
    .map((p, i) => `${i + 1}. ${p.title} — ${p.url}\n   ${p.why}${p.apply ? `\n   ${p.apply}` : ""}`)
    .join("\n\n");
  return `ATLAS · Watch · week of ${d.weekOf}\n${d.title}\n\n${d.intro}\n\n${picks}\n\nArchive: ${ORIGIN}/watch`;
}

// ── Schema (lazy, like watch.ts) ────────────────────────────────────

let schemaReady: Promise<boolean> | null = null;
export function ensureDigestSchema(): Promise<boolean> {
  if (!schemaReady) {
    schemaReady = (async () => {
      try {
        await db.execute(sql`CREATE TABLE IF NOT EXISTS watch_digests (
          id serial PRIMARY KEY,
          week_of text NOT NULL,
          title text NOT NULL,
          intro text NOT NULL DEFAULT '',
          picks jsonb NOT NULL DEFAULT '[]',
          model text,
          council_session_id int,
          created_at timestamptz NOT NULL DEFAULT now(),
          emailed_at timestamptz,
          email_status text
        )`);
        return true;
      } catch (err) {
        console.error("watchdigest: schema bootstrap failed", err);
        schemaReady = null;
        return false;
      }
    })();
  }
  return schemaReady;
}

export interface StoredDigest {
  id: number;
  weekOf: string;
  title: string;
  intro: string;
  picks: DigestPick[];
  model: string | null;
  councilSessionId: number | null;
  createdAt: string;
  emailedAt: string | null;
  emailStatus: string | null;
}

type DigestRow = {
  id: number;
  week_of: string;
  title: string;
  intro: string;
  picks: unknown;
  model: string | null;
  council_session_id: number | null;
  created_at: Date | string;
  emailed_at: Date | string | null;
  email_status: string | null;
};

function rowToDigest(r: DigestRow): StoredDigest {
  const picks = Array.isArray(r.picks)
    ? (r.picks as DigestPick[])
    : (JSON.parse(String(r.picks ?? "[]")) as DigestPick[]);
  return {
    id: r.id,
    weekOf: r.week_of,
    title: r.title,
    intro: r.intro,
    picks,
    model: r.model,
    councilSessionId: r.council_session_id,
    createdAt: new Date(r.created_at).toISOString(),
    emailedAt: r.emailed_at ? new Date(r.emailed_at).toISOString() : null,
    emailStatus: r.email_status,
  };
}

export async function listDigests(limit = 12): Promise<StoredDigest[]> {
  if (!(await ensureDigestSchema())) return [];
  const rows = (await db.execute(sql`
    SELECT * FROM watch_digests ORDER BY created_at DESC, id DESC
    LIMIT ${Math.max(1, Math.min(50, limit))}`)) as unknown as DigestRow[];
  return rows.map(rowToDigest);
}

/** The reflect's question: is a digest owed? */
export async function digestDue(): Promise<boolean> {
  if (!(await ensureDigestSchema())) return false;
  const r = (await db.execute(sql`
    SELECT (SELECT max(last_fetched_at) FROM watch_sources) AS last_run,
           (SELECT max(created_at) FROM watch_digests) AS last_digest,
           (SELECT count(*)::int FROM watch_items
            WHERE fetched_at > coalesce((SELECT max(created_at) FROM watch_digests), '1970-01-01'::timestamptz)) AS fresh
  `)) as unknown as { last_run: Date | string | null; last_digest: Date | string | null; fresh: number }[];
  if (!r[0]) return false;
  return isDigestDue(r[0].last_run, r[0].last_digest, Number(r[0].fresh ?? 0));
}

// ── Building one ────────────────────────────────────────────────────

export interface DigestBuildResult {
  digest?: StoredDigest;
  error?: string;
  vision?: { read: number; calls: number };
  via?: "council" | "direct";
  email?: { status: string; note: string } | null;
  ms: number;
}

async function fetchCandidates(): Promise<Candidate[]> {
  const rows = (await db.execute(sql`
    SELECT i.id, s.name AS source, s.category, i.title, i.url, i.image, i.summary, i.notable
    FROM watch_items i JOIN watch_sources s ON s.id = i.source_id
    WHERE i.fetched_at > now() - make_interval(days => ${CANDIDATE_WINDOW_DAYS})
    ORDER BY i.fetched_at DESC, i.id DESC
    LIMIT 200`)) as unknown as Candidate[];
  return rankCandidates(rows);
}

/**
 * The whole part B pass: candidates → vision reads → council → parse →
 * store → email. Any failure returns {error} rather than throwing; the
 * caller (reflect, or the route) reports it and the due-gate keeps it
 * owed for tomorrow.
 */
export async function buildDigest(
  opts: { email?: boolean; deadlineMs?: number } = {}
): Promise<DigestBuildResult> {
  const t0 = Date.now();
  const deadlineMs = opts.deadlineMs ?? DIGEST_DEADLINE_MS;
  const pastDeadline = () => Date.now() - t0 > deadlineMs;
  if (!(await ensureDigestSchema())) return { error: "digest store unavailable", ms: Date.now() - t0 };

  const candidates = await fetchCandidates();
  if (candidates.length < DIGEST_PICKS)
    return { error: `only ${candidates.length} items in the window - not enough to pick from`, ms: Date.now() - t0 };

  const vision = await visionReads(candidates, pastDeadline);

  const question = buildDigestQuestion(candidates);
  let parsed: ParsedDigest | null = null;
  let via: "council" | "direct" = "council";
  let model: string | null = null;
  let sessionId: number | null = null;
  try {
    const remaining = Math.max(20_000, deadlineMs - (Date.now() - t0));
    // a.100: maxRounds 0 - the classic one-shot poll (positions → synthesis
    // → DA). Session 37 spent the whole budget on chaired discussion and
    // never reached a synthesis; the poll reaches one in a third the time,
    // and the DA still attacks the finished pick list.
    // a.101: synthMaxTokens 4096 - session 38's five-pick JSON was cut at
    // the default 2,048 and shipped as four (the a.94 shape, one layer up).
    const council = await withBudget(
      deliberate(question, DIGEST_SYSTEM, { maxRounds: 0, synthMaxTokens: 4096 }),
      remaining,
      "digest council"
    );
    model = council.reply.model;
    sessionId = council.sessionId ?? null;
    parsed = parseDigestReply(council.reply.content, candidates.length);
  } catch (err) {
    console.error("watchdigest: council failed", err);
  }
  if (!parsed) {
    // The council spoke prose, or ran long. One direct call, same brief.
    via = "direct";
    try {
      const { getProvider } = await import("./providers");
      const reply = await getProvider().chat(
        DIGEST_SYSTEM,
        [{ role: "user", content: question }],
        { maxTokens: 3000 }
      );
      model = reply.model;
      parsed = parseDigestReply(reply.content, candidates.length);
    } catch (err) {
      console.error("watchdigest: direct call failed", err);
    }
  }
  if (!parsed) return { error: "no parseable digest from two attempts", vision, ms: Date.now() - t0 };

  const picks: DigestPick[] = parsed.picks.map((p) => {
    const c = candidates[p.n - 1];
    return {
      itemId: c.id,
      title: c.title,
      url: c.url,
      image: c.image,
      source: c.source,
      category: c.category,
      why: p.why,
      apply: p.apply,
    };
  });

  const weekOf = centralDateStr(new Date());
  const rows = (await db.execute(sql`
    INSERT INTO watch_digests (week_of, title, intro, picks, model, council_session_id)
    VALUES (${weekOf}, ${parsed.title}, ${parsed.intro}, ${JSON.stringify(picks)}::jsonb, ${model}, ${sessionId})
    RETURNING *`)) as unknown as DigestRow[];
  const digest = rowToDigest(rows[0]);

  let email: DigestBuildResult["email"] = null;
  if (opts.email !== false) email = await emailDigest(digest.id);

  return { digest: { ...digest, emailStatus: email?.status ?? digest.emailStatus }, vision, via, email, ms: Date.now() - t0 };
}

/** Send (or resend) one stored digest to the Owner. Standing instruction - the
 *  recipient is the Owner themselves, so it sends without an approval gate. */
export async function emailDigest(id: number): Promise<{ status: string; note: string }> {
  if (!(await ensureDigestSchema())) return { status: "failed", note: "digest store unavailable" };
  const rows = (await db.execute(sql`SELECT * FROM watch_digests WHERE id = ${id} LIMIT 1`)) as unknown as DigestRow[];
  if (!rows.length) return { status: "failed", note: "no such digest" };
  const d = rowToDigest(rows[0]);
  const subject = `ATLAS Watch — ${d.title} (week of ${d.weekOf})`;
  try {
    const r = await queueMessage({
      transport: "gmail-personal",
      to: OWNER_EMAIL,
      subject,
      body: digestText(d),
      html: digestHtml(d),
      source: "watch",
    });
    await db.execute(sql`
      UPDATE watch_digests
      SET email_status = ${r.status}, emailed_at = ${r.status === "sent" ? sql`now()` : sql`emailed_at`}
      WHERE id = ${id}`);
    return { status: r.status, note: r.note };
  } catch (err) {
    const note = (err instanceof Error ? err.message : "send failed").slice(0, 200);
    await db.execute(sql`UPDATE watch_digests SET email_status = 'failed' WHERE id = ${id}`).catch(() => {});
    return { status: "failed", note };
  }
}
