import { db } from "@/db";
import { inArray, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { getProvider } from "./providers";

/**
 * a.95 - Watch, part A: sources and the collector (build queue item 3A).
 *
 * the Owner builds sites and runs their business's socials. Watch is
 * craft intelligence, not competitive intelligence: once a week, what is the
 * best current design work, where is it, what does it look like, and why is
 * it worth a second look. Part A (this file) is the SOURCES and the
 * COLLECTOR. Part B (3B) is the digest the council writes over these items
 * and the view that shows it.
 *
 * Two tables:
 *   watch_sources - one row per place to look. Three kinds:
 *                   feed   - RSS / Atom / RDF at `feed_url`; the cheap, honest path.
 *                   html   - a gallery page with no feed; item links are the
 *                            anchors on `url` whose href matches `pattern`.
 *                            Each NEW item is then fetched once for its
 *                            og:title / og:image / og:description.
 *                   manual - a place that needs a login (Instagram, LinkedIn)
 *                            or a browser. Listed so it is not forgotten,
 *                            never fetched here (`login_required`). Queue rule
 *                            3 allows reading behind a login, but a server on
 *                            Vercel is not where that should happen - that is
 *                            the PC helper's browser, and a 3B/3C decision.
 *   watch_items   - what was found: title, link, thumbnail, one line of
 *                   "why it is notable" from ONE fast-tier call per run
 *                   (the queue says one model call per item; batching the
 *                   run's items into one call is the same information for
 *                   a fraction of the cost), plus `saved` for the swipe file
 *                   (3B's button).
 *
 * WEEKLY without a weekly cron (ATLAS-MAP §1, §10): `watchDue()` is a due-gate
 * the daily /api/pulse calls; the run itself has a deadline so the route
 * always returns. A source that fails does not fail the run - its error is
 * written on its row and the next run tries again.
 *
 * Everything that decides something is pure and exported: the feed parser,
 * the link extractor, the Open Graph reader, the slug humaniser, the reply
 * parser, the due rule, the seed list. None of it needs Postgres or a key.
 */

export type SourceKind = "feed" | "html" | "manual";
export type SourceCategory =
  | "gallery"
  | "community"
  | "craft"
  | "motion"
  | "type"
  | "architecture"
  | "social";

export interface WatchSource {
  id: number;
  name: string;
  url: string;
  feedUrl: string | null;
  kind: SourceKind;
  pattern: string | null;
  category: SourceCategory;
  loginRequired: boolean;
  enabled: boolean;
  note: string;
  lastFetchedAt: string | null;
  lastError: string | null;
  items: number;
}

export interface FeedItem {
  title: string;
  url: string;
  image: string | null;
  summary: string;
  publishedAt: string | null; // ISO
}

export interface WatchItem {
  id: number;
  sourceId: number;
  source: string;
  category: string;
  title: string;
  url: string;
  image: string | null;
  summary: string;
  notable: string;
  publishedAt: string | null;
  fetchedAt: string;
  saved: boolean;
}

/** New items kept per source per run - the rest wait for next week. */
export const ITEMS_PER_SOURCE = 8;
/** Items per "why" call - the fast tier trails off past ~20 (seen live, a.96). */
export const NOTABLE_BATCH = 16;
/** Calls per run; × NOTABLE_BATCH = items described per run. */
export const NOTABLE_CALLS_MAX = 14;
/** "Why" calls in flight at once (a.98). */
export const DESCRIBE_CONCURRENCY = 4;
/** Sources fetched concurrently. */
export const FETCH_CONCURRENCY = 4;
export const FETCH_TIMEOUT_MS = 12_000;
/** The run stops STARTING sources after this long (route cap is 300 s). */
export const RUN_DEADLINE_MS = 170_000;
/** Weekly = due when the last successful fetch is older than this. */
export const WEEK_MS = 6.5 * 86400_000;
export const MAX_BODY_CHARS = 1_500_000;
export const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 ATLAS-watch/0.9";

// ── Pure helpers ────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

export function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

export function stripTags(s: string): string {
  // Atom serves HTML entity-encoded inside <content>; decode, strip, decode.
  const once = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  const html = /<[a-z]/i.test(once) ? once : decodeEntities(once);
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\s+/g, " ")
    .trim();
}

function tag(block: string, name: string): string | null {
  const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "i");
  const m = block.match(re);
  if (!m) return null;
  const inner = m[1].trim();
  const cdata = inner.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  return (cdata ? cdata[1] : inner).trim();
}

function attr(block: string, name: string): string | null {
  const m = block.match(new RegExp(`\\s${name}=["']([^"']*)["']`, "i"));
  return m ? decodeEntities(m[1]) : null;
}

function firstImg(html: string | null): string | null {
  if (!html) return null;
  const m = html.match(/<img\b[^>]*?\s(?:data-src|src)=["']([^"']+)["']/i);
  return m ? m[1] : null;
}

function isoDate(s: string | null): string | null {
  if (!s) return null;
  const d = new Date(s.trim());
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * RSS 2.0 / RDF `<item>` and Atom `<entry>`, without an XML parser - the
 * feeds in the seed list are well-formed enough for a tag scan, and a feed
 * that is not simply yields fewer items, never a crash.
 */
export function parseFeed(xml: string, max = 30): FeedItem[] {
  const out: FeedItem[] = [];
  const blocks = xml.match(/<(?:item|entry)(?:\s[^>]*)?>[\s\S]*?<\/(?:item|entry)>/gi) ?? [];
  for (const b of blocks) {
    if (out.length >= max) break;
    const title = stripTags(tag(b, "title") ?? "");
    // Atom: <link href="…" rel="alternate"/> ; RSS: <link>…</link>
    let url = tag(b, "link") ?? "";
    if (!url || url.startsWith("<")) {
      const links = b.match(/<link\b[^>]*>/gi) ?? [];
      const alt =
        links.find((l) => /rel=["']alternate["']/i.test(l)) ??
        links.find((l) => !/rel=/i.test(l)) ??
        links[0];
      url = alt ? (attr(alt, "href") ?? "") : "";
    }
    url = url.trim();
    if (!title || !/^https?:\/\//i.test(url)) continue;
    const content = tag(b, "content:encoded") ?? tag(b, "content") ?? tag(b, "description") ?? tag(b, "summary");
    const media = b.match(/<(?:media:content|media:thumbnail|enclosure)\b[^>]*?\s(?:url)=["']([^"']+)["']/i);
    const image =
      (media ? media[1] : null) ?? firstImg(content) ?? null;
    const summary = stripTags(content ?? "").slice(0, 300);
    const publishedAt = isoDate(
      tag(b, "pubDate") ?? tag(b, "published") ?? tag(b, "updated") ?? tag(b, "dc:date")
    );
    out.push({ title: title.slice(0, 200), url, image, summary, publishedAt });
  }
  return out;
}

/** Resolve a possibly-relative href against a page URL. */
export function absolutize(href: string, base: string): string | null {
  try {
    const u = new URL(decodeEntities(href.trim()), base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Item links on a gallery page: every anchor whose resolved href matches
 * the source's pattern, in page order, unique. The title is NOT taken from
 * the anchor - gallery anchors say "preview" and "View details" - the item
 * page's Open Graph tags or, failing that, its slug supply it.
 */
export function extractLinks(html: string, pattern: string, base: string, max = 40): string[] {
  let re: RegExp;
  try {
    re = new RegExp(pattern, "i");
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  const anchors = html.match(/<a\b[^>]*\shref=["'][^"']+["'][^>]*>/gi) ?? [];
  for (const a of anchors) {
    const href = attr(a, "href");
    if (!href) continue;
    const abs = absolutize(href, base);
    if (!abs || !re.test(abs) || seen.has(abs)) continue;
    seen.add(abs);
    out.push(abs);
    if (out.length >= max) break;
  }
  return out;
}

export interface OpenGraph {
  title: string | null;
  image: string | null;
  description: string | null;
}

/** og:* first, then <title> / meta description. */
export function parseOg(html: string, base?: string): OpenGraph {
  const head = html.slice(0, 200_000);
  const meta = (names: string[]): string | null => {
    for (const n of names) {
      const re = new RegExp(
        `<meta\\b[^>]*?(?:property|name)=["']${n}["'][^>]*?content=["']([^"']*)["']|<meta\\b[^>]*?content=["']([^"']*)["'][^>]*?(?:property|name)=["']${n}["']`,
        "i"
      );
      const m = head.match(re);
      const v = m ? (m[1] ?? m[2]) : null;
      if (v && v.trim()) return decodeEntities(v.trim());
    }
    return null;
  };
  const title = meta(["og:title", "twitter:title"]) ?? stripTags(tag(head, "title") ?? "") ?? null;
  let image = meta(["og:image", "og:image:url", "twitter:image", "twitter:image:src"]);
  if (image && base) image = absolutize(image, base) ?? image;
  const description = meta(["og:description", "twitter:description", "description"]);
  return {
    title: title ? title.slice(0, 200) : null,
    image,
    description: description ? description.slice(0, 300) : null,
  };
}

/** "https://x.com/sites/kononenko-architectural-bureau" → "Kononenko Architectural Bureau". */
export function humanizeSlug(url: string): string {
  try {
    const u = new URL(url);
    const parts = u.pathname.split("/").filter(Boolean);
    const last = parts[parts.length - 1] ?? u.hostname;
    const words = decodeURIComponent(last)
      .replace(/\.[a-z0-9]{2,5}$/i, "")
      .replace(/^[a-z0-9]{5,10}[-_](?=[a-z])/i, (m) => (/\d/.test(m) ? "" : m)) // Godly's "/i/zq9r41a-name"
      .replace(/[-_+]+/g, " ")
      .trim();
    if (!words || parts.length === 0) return u.hostname.replace(/^www\./, "");
    return words.replace(/\b\w/g, (c) => c.toUpperCase());
  } catch {
    return url;
  }
}

export function itemHash(url: string): string {
  return createHash("sha256").update(url.toLowerCase().replace(/\/+$/, ""), "utf8").digest("hex").slice(0, 32);
}

/** The weekly due-gate. Never run → due. */
export function isWatchDue(lastRunAt: Date | string | null, now = new Date()): boolean {
  if (!lastRunAt) return true;
  const t = new Date(lastRunAt).getTime();
  if (Number.isNaN(t)) return true;
  return now.getTime() - t > WEEK_MS;
}

// ── The model's one line ────────────────────────────────────────────

export const NOTABLE_SYSTEM = `You are the Watch module of ATLAS, the Owner's personal AI. The Owner has a day job and studies, and the one web surface they own is ATLAS itself. Once a week ATLAS collects the best current design work - websites, motion, type, architecture and interiors - and you write, for each item, ONE line on why it is worth their attention: the specific move (a layout, a type pairing, a transition, a colour decision, a strong visual move) that they could steal for ATLAS. Craft, not news.

Return a JSON array, nothing else, with an entry for EVERY item: [{"n": <item number>, "why": "<one line, under 30 words, concrete, no hype>"}]. When the title and description are all you have, say what they suggest, plainly - never invent what a page shows. Omit an item only if it is plainly not design at all (a job ad, a sale).`;

export function buildNotablePrompt(
  items: { n: number; source: string; title: string; url: string; summary: string }[]
): string {
  return items
    .map(
      (it) =>
        `[${it.n}] ${it.source} · ${it.title}\n    ${it.url}` +
        (it.summary ? `\n    ${it.summary.slice(0, 240)}` : "")
    )
    .join("\n");
}

/** Tolerant of fences, prose, and a cut array (the a.94 lesson, kept). */
export function parseNotable(raw: string): Map<number, string> {
  const out = new Map<number, string>();
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();
  const start = text.indexOf("[");
  if (start === -1) return out;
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
    const lastBrace = text.lastIndexOf("}");
    if (lastBrace <= start) return out;
    try {
      arr = JSON.parse(text.slice(start, lastBrace + 1) + "]");
    } catch {
      return out;
    }
  }
  if (!Array.isArray(arr)) return out;
  for (const it of arr) {
    if (!it || typeof it !== "object") continue;
    const o = it as Record<string, unknown>;
    const n = typeof o.n === "number" ? o.n : Number(o.n);
    const why = typeof o.why === "string" ? o.why.trim() : "";
    if (!Number.isInteger(n) || why.length < 8) continue;
    out.set(n, why.slice(0, 280));
  }
  return out;
}

// ── The seed list ───────────────────────────────────────────────────

export interface SeedSource {
  name: string;
  url: string;
  feedUrl?: string;
  kind: SourceKind;
  pattern?: string;
  category: SourceCategory;
  loginRequired?: boolean;
  enabled?: boolean;
  note?: string;
}

/**
 * The s57 pick, from the council's proposal plus what actually answered a
 * fetch the night it was written. `manual` rows are the logged-in places -
 * kept on the list so 3B can decide how to read them, never fetched here.
 * Adding a source later is a row, not a release: POST /api/admin/watch
 * {op:"add"}.
 */
export const SEED_SOURCES: SeedSource[] = [
  // galleries and awards
  { name: "Awwwards — Sites of the Day", url: "https://www.awwwards.com/websites/sites_of_the_day/", feedUrl: "https://www.awwwards.com/feed", kind: "feed", category: "gallery", note: "the daily winner with its screenshot; motion-heavy, agency-grade" },
  { name: "Hoverstat.es", url: "https://hoverstat.es/", kind: "html", pattern: "hoverstat\\.es/features/[^/?#]+", category: "gallery", note: "council pick: agency aesthetic, micro-interactions" },
  { name: "Godly", url: "https://godly.website/", kind: "html", pattern: "godly\\.website/i/[^/?#]+", category: "gallery", note: "astronomically good web design, curated" },
  { name: "Minimal Gallery", url: "https://minimal.gallery/", feedUrl: "https://minimal.gallery/feed/", kind: "feed", category: "gallery", note: "restraint; the closest to the company's register" },
  { name: "One Page Love", url: "https://onepagelove.com/", feedUrl: "https://onepagelove.com/feed", kind: "feed", category: "gallery", note: "single-page sites - landing page structure" },
  { name: "Curated.design", url: "https://www.curated.design/", kind: "manual", category: "gallery", enabled: false, note: "rss.xml is an empty channel and the gallery is client-rendered - PC browser later" },
  { name: "httpster", url: "https://httpster.net/", kind: "html", pattern: "httpster\\.net/website/[^/?#]+", category: "gallery", note: "totally rocking websites; type-led" },
  { name: "Dark Mode Design", url: "https://www.darkmodedesign.com/", kind: "html", pattern: "^https?://(?!www\\.darkmodedesign\\.com)[^/]+/?$", category: "gallery", note: "dark UI done well" },
  { name: "Landing.love", url: "https://www.landing.love/", kind: "html", pattern: "\\?ref=landing\\.love", category: "gallery", note: "landing pages with motion" },
  { name: "Made in Webflow — popular", url: "https://www.webflow.com/made-in-webflow/popular", kind: "html", pattern: "webflow\\.com/made-in-webflow/website/[^/?#]+", category: "gallery", note: "what no-code shops ship this month" },
  { name: "Brutalist Websites", url: "https://brutalistwebsites.com/", kind: "html", pattern: "^https?://(?!brutalistwebsites\\.com)[^/]+/?$", category: "gallery", note: "the raw end of the spectrum" },
  { name: "Siteinspire", url: "https://www.siteinspire.com/", kind: "html", pattern: "siteinspire\\.com/websites/\\d+", category: "gallery", note: "bot-checked from some networks; may need the PC browser" },
  { name: "Land-book", url: "https://land-book.com/", kind: "html", pattern: "land-book\\.com/website/[^/?#]+", category: "gallery", note: "403 from the sandbox; try from Vercel" },
  { name: "CSS Design Awards", url: "https://www.cssdesignawards.com/", kind: "manual", category: "gallery", enabled: false, note: "client-rendered; nothing in the HTML - PC browser later" },
  { name: "Mobbin", url: "https://mobbin.com/", kind: "manual", category: "gallery", loginRequired: true, enabled: false, note: "app and web UI patterns; screens behind a login" },
  // community
  { name: "Dribbble — popular", url: "https://dribbble.com/shots/popular", feedUrl: "https://dribbble.com/shots/popular.rss", kind: "feed", category: "community", note: "bot interstitial (202) from the sandbox; may answer from Vercel" },
  { name: "Behance — featured projects", url: "https://www.behance.net/", feedUrl: "https://www.behance.net/feeds/projects", kind: "feed", category: "community" },
  // craft
  { name: "Codrops", url: "https://tympanus.net/codrops/", feedUrl: "https://tympanus.net/codrops/feed/", kind: "feed", category: "craft", note: "effects, demos, the Collective" },
  { name: "Smashing Magazine", url: "https://www.smashingmagazine.com/", feedUrl: "https://www.smashingmagazine.com/feed/", kind: "feed", category: "craft" },
  // motion
  { name: "GSAP Showcase", url: "https://gsap.com/showcase/", kind: "html", pattern: "^https?://(?!(?:[a-z0-9-]+\\.)*gsap\\.com|(?:[a-z0-9-]+\\.)*greensock\\.com|(?:www\\.)?linkedin\\.com|(?:www\\.)?twitter\\.com|(?:www\\.)?x\\.com|(?:www\\.)?youtube\\.com|(?:www\\.)?github\\.com|(?:www\\.)?bsky\\.app)[^/]+/?$", category: "motion", note: "sites built on GSAP; the external links on the page" },
  { name: "Framer Gallery", url: "https://www.framer.com/gallery/", kind: "manual", category: "motion", enabled: false, note: "gallery is client-rendered; revisit with the PC browser" },
  { name: "LottieFiles blog", url: "https://lottiefiles.com/blog", kind: "manual", category: "motion", enabled: false, note: "403 to non-browser fetches" },
  // type
  { name: "Typewolf", url: "https://www.typewolf.com/", feedUrl: "https://www.typewolf.com/feed", kind: "feed", category: "type", note: "site of the day, chosen for the type" },
  { name: "Fonts In Use", url: "https://fontsinuse.com/", feedUrl: "https://fontsinuse.com/main.rss", kind: "feed", category: "type", note: "/feed returns 500; main.rss is the advertised one" },
  { name: "Pangram Pangram — Journal", url: "https://pangrampangram.com/blogs/journal", feedUrl: "https://pangrampangram.com/blogs/journal.atom", kind: "feed", category: "type" },
  { name: "Klim Type Foundry — blog", url: "https://klim.co.nz/blog/", kind: "html", pattern: "klim\\.co\\.nz/blog/[^/?#]+/?$", category: "type" },
  // architecture, interiors, the visual culture the company's posts live in
  { name: "Dezeen", url: "https://www.dezeen.com/", feedUrl: "https://www.dezeen.com/feed/", kind: "feed", category: "architecture" },
  { name: "ArchDaily", url: "https://www.archdaily.com/", feedUrl: "https://www.archdaily.com/feed", kind: "feed", category: "architecture" },
  { name: "Design Milk", url: "https://design-milk.com/", feedUrl: "https://design-milk.com/feed/", kind: "feed", category: "architecture" },
  { name: "Creative Boom", url: "https://www.creativeboom.com/", feedUrl: "https://www.creativeboom.com/feed/", kind: "feed", category: "craft" },
  { name: "It's Nice That", url: "https://www.itsnicethat.com/", kind: "html", pattern: "itsnicethat\\.com/(?:articles|features)/[^/?#]+", category: "craft" },
  // logged-in social - listed, not fetched (rule 3 allows reading; 3B decides the browser path)
  { name: "Instagram — architecture & design accounts", url: "https://www.instagram.com/", kind: "manual", category: "social", loginRequired: true, enabled: false, note: "see watch_sources.note on each account row once 3B adds them; the collector never logs in from the server" },
  { name: "LinkedIn — builders and architects", url: "https://www.linkedin.com/feed/", kind: "manual", category: "social", loginRequired: true, enabled: false, note: "same: PC browser path, 3B" },
];

// ── Schema (lazy, like ledger.ts) ───────────────────────────────────

let schemaReady: Promise<boolean> | null = null;
export function ensureWatchSchema(): Promise<boolean> {
  if (!schemaReady) {
    schemaReady = (async () => {
      try {
        await db.execute(sql`CREATE TABLE IF NOT EXISTS watch_sources (
          id serial PRIMARY KEY,
          name text NOT NULL,
          url text NOT NULL UNIQUE,
          feed_url text,
          kind text NOT NULL DEFAULT 'feed',
          pattern text,
          category text NOT NULL DEFAULT 'gallery',
          login_required boolean NOT NULL DEFAULT false,
          enabled boolean NOT NULL DEFAULT true,
          note text NOT NULL DEFAULT '',
          last_fetched_at timestamptz,
          last_error text,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )`);
        await db.execute(sql`CREATE TABLE IF NOT EXISTS watch_items (
          id serial PRIMARY KEY,
          source_id int NOT NULL REFERENCES watch_sources(id) ON DELETE CASCADE,
          title text NOT NULL,
          url text NOT NULL,
          hash text NOT NULL UNIQUE,
          image text,
          summary text NOT NULL DEFAULT '',
          notable text NOT NULL DEFAULT '',
          published_at timestamptz,
          fetched_at timestamptz NOT NULL DEFAULT now(),
          saved boolean NOT NULL DEFAULT false
        )`);
        await db.execute(
          sql`CREATE INDEX IF NOT EXISTS watch_items_fetched ON watch_items (fetched_at DESC)`
        );
        return true;
      } catch (err) {
        console.error("watch: schema bootstrap failed", err);
        schemaReady = null;
        return false;
      }
    })();
  }
  return schemaReady;
}

// ── Sources ─────────────────────────────────────────────────────────

type SourceRow = {
  id: number;
  name: string;
  url: string;
  feed_url: string | null;
  kind: SourceKind;
  pattern: string | null;
  category: SourceCategory;
  login_required: boolean;
  enabled: boolean;
  note: string;
  last_fetched_at: Date | string | null;
  last_error: string | null;
  items: number;
};

function rowToSource(r: SourceRow): WatchSource {
  return {
    id: r.id,
    name: r.name,
    url: r.url,
    feedUrl: r.feed_url,
    kind: r.kind,
    pattern: r.pattern,
    category: r.category,
    loginRequired: r.login_required,
    enabled: r.enabled,
    note: r.note,
    lastFetchedAt: r.last_fetched_at ? new Date(r.last_fetched_at).toISOString() : null,
    lastError: r.last_error,
    items: Number(r.items ?? 0),
  };
}

export async function listSources(): Promise<WatchSource[]> {
  if (!(await ensureWatchSchema())) return [];
  const rows = (await db.execute(sql`
    SELECT s.*, (SELECT count(*)::int FROM watch_items i WHERE i.source_id = s.id) AS items
    FROM watch_sources s ORDER BY s.category, s.id`)) as unknown as SourceRow[];
  return rows.map(rowToSource);
}

/** Insert every seed whose url is not already a row. Idempotent. */
export async function seedSources(seeds: SeedSource[] = SEED_SOURCES): Promise<{ added: number; total: number }> {
  if (!(await ensureWatchSchema())) return { added: 0, total: 0 };
  let added = 0;
  for (const s of seeds) {
    const r = (await db.execute(sql`
      INSERT INTO watch_sources (name, url, feed_url, kind, pattern, category, login_required, enabled, note)
      VALUES (${s.name}, ${s.url}, ${s.feedUrl ?? null}, ${s.kind}, ${s.pattern ?? null}, ${s.category},
              ${s.loginRequired ?? false}, ${s.enabled ?? s.kind !== "manual"}, ${s.note ?? ""})
      ON CONFLICT (url) DO NOTHING RETURNING id`)) as unknown as { id: number }[];
    if (r.length) added++;
  }
  const total = (await db.execute(sql`SELECT count(*)::int AS n FROM watch_sources`)) as unknown as { n: number }[];
  return { added, total: total[0]?.n ?? 0 };
}

export async function addSource(s: SeedSource): Promise<WatchSource | { error: string }> {
  if (!(await ensureWatchSchema())) return { error: "watch unavailable" };
  if (!s.name?.trim() || !/^https?:\/\//i.test(s.url ?? "")) return { error: "name and http(s) url required" };
  if (s.pattern) {
    try {
      new RegExp(s.pattern);
    } catch {
      return { error: "pattern is not a valid regular expression" };
    }
  }
  const { added } = await seedSources([s]);
  if (!added) return { error: "a source with that url already exists" };
  const rows = await listSources();
  return rows.find((r) => r.url === s.url) ?? { error: "insert vanished" };
}

export async function setSourceEnabled(id: number, enabled: boolean): Promise<boolean> {
  if (!(await ensureWatchSchema())) return false;
  const r = (await db.execute(
    sql`UPDATE watch_sources SET enabled = ${enabled}, updated_at = now() WHERE id = ${id} RETURNING id`
  )) as unknown as { id: number }[];
  return r.length > 0;
}

// ── Fetching ────────────────────────────────────────────────────────

export async function fetchText(url: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<{ ok: true; text: string; status: number } | { ok: false; error: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: "follow",
      headers: {
        "user-agent": USER_AGENT,
        accept: "text/html,application/xhtml+xml,application/xml,application/rss+xml,application/atom+xml;q=0.9,*/*;q=0.8",
        "accept-language": "en-US,en;q=0.9",
      },
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const text = (await res.text()).slice(0, MAX_BODY_CHARS);
    return { ok: true, text, status: res.status };
  } catch (err) {
    const msg = err instanceof Error ? (err.name === "AbortError" ? `timeout after ${timeoutMs} ms` : err.message) : "fetch failed";
    return { ok: false, error: msg.slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

/** Feed autodiscovery on an HTML page, for sources whose feed moved. */
export function discoverFeed(html: string, base: string): string | null {
  const m = html.match(/<link\b[^>]*\stype=["']application\/(?:rss|atom)\+xml["'][^>]*>/i);
  if (!m) return null;
  const href = attr(m[0], "href");
  return href ? absolutize(href, base) : null;
}

/** Everything a source currently shows, before the "is it new" check. */
export async function collectSource(
  src: Pick<WatchSource, "url" | "feedUrl" | "kind" | "pattern">
): Promise<{ items: FeedItem[]; via: string } | { error: string }> {
  if (src.kind === "manual") return { error: "manual source" };
  if (src.kind === "feed" && src.feedUrl) {
    const r = await fetchText(src.feedUrl);
    if (r.ok) {
      const items = parseFeed(r.text);
      if (items.length) return { items, via: "feed" };
      // A feed URL that now serves HTML: try autodiscovery once.
      const found = discoverFeed(r.text, src.feedUrl);
      if (found && found !== src.feedUrl) {
        const r2 = await fetchText(found);
        if (r2.ok) {
          const items2 = parseFeed(r2.text);
          if (items2.length) return { items: items2, via: `feed:${found}` };
        }
      }
      return { error: "feed had no items" };
    }
    // Feed down: the page itself may advertise another feed.
    const page = await fetchText(src.url);
    if (page.ok) {
      const found = discoverFeed(page.text, src.url);
      if (found && found !== src.feedUrl) {
        const r2 = await fetchText(found);
        if (r2.ok) {
          const items = parseFeed(r2.text);
          if (items.length) return { items, via: `feed:${found}` };
        }
      }
    }
    return { error: `feed ${r.error}` };
  }
  if (!src.pattern) return { error: "html source without a pattern" };
  const page = await fetchText(src.url);
  if (!page.ok) return { error: `page ${page.error}` };
  const links = extractLinks(page.text, src.pattern, src.url);
  if (!links.length) return { error: "no links matched the pattern" };
  return {
    items: links.map((url) => ({ title: humanizeSlug(url), url, image: null, summary: "", publishedAt: null })),
    via: "html",
  };
}

// ── The run ─────────────────────────────────────────────────────────

export interface SourceRunResult {
  id: number;
  name: string;
  status: "ok" | "error" | "skipped";
  found?: number;
  added?: number;
  via?: string;
  error?: string;
}

export interface WatchRunResult {
  sources: SourceRunResult[];
  added: number;
  described: number;
  model: string | null;
  ms: number;
  deadlineHit: boolean;
}

type PendingItem = { sourceId: number; source: string; item: FeedItem; needsOg: boolean };

async function runPool<T>(items: T[], concurrency: number, fn: (t: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length) {
      const it = items[i++];
      await fn(it);
    }
  });
  await Promise.all(workers);
}

/**
 * One weekly pass: every enabled, fetchable source; new items only (the URL
 * hash decides); item pages fetched for Open Graph when the source gave no
 * title or picture; one fast-tier call for the "why" lines; rows written.
 * A source failing writes its error and moves on.
 */
export async function runWatch(opts: { perSource?: number; deadlineMs?: number; onlyId?: number } = {}): Promise<WatchRunResult> {
  const t0 = Date.now();
  const perSource = opts.perSource ?? ITEMS_PER_SOURCE;
  const deadlineMs = opts.deadlineMs ?? RUN_DEADLINE_MS;
  const empty: WatchRunResult = { sources: [], added: 0, described: 0, model: null, ms: 0, deadlineHit: false };
  if (!(await ensureWatchSchema())) return empty;
  const sources = (await listSources()).filter(
    (s) => s.enabled && s.kind !== "manual" && (opts.onlyId ? s.id === opts.onlyId : true)
  );
  const results: SourceRunResult[] = [];
  const pending: PendingItem[] = [];
  let deadlineHit = false;

  await runPool(sources, FETCH_CONCURRENCY, async (s) => {
    if (Date.now() - t0 > deadlineMs) {
      deadlineHit = true;
      results.push({ id: s.id, name: s.name, status: "skipped", error: "deadline" });
      return;
    }
    try {
      await collectOne(s);
    } catch (err) {
      // a.96: a throw here used to take the whole run down with it.
      const msg = (err instanceof Error ? err.message : "source failed").slice(0, 300);
      results.push({ id: s.id, name: s.name, status: "error", error: msg });
      await db.execute(sql`UPDATE watch_sources SET last_error = ${msg}, updated_at = now() WHERE id = ${s.id}`).catch(() => {});
    }
  });

  async function collectOne(s: WatchSource): Promise<void> {
    const r = await collectSource(s);
    if ("error" in r) {
      results.push({ id: s.id, name: s.name, status: "error", error: r.error });
      await db.execute(sql`UPDATE watch_sources SET last_error = ${r.error}, updated_at = now() WHERE id = ${s.id}`);
      return;
    }
    // a.96: drizzle's sql template spreads a JS array into "($1, $2, …)",
    // which ANY(…::text[]) rejects - the first live run died on this line
    // for every source at once. inArray builds the IN list properly.
    const hashes = r.items.map((it) => itemHash(it.url));
    const known = hashes.length
      ? ((await db.execute(
          sql`SELECT hash FROM watch_items WHERE ${inArray(sql`hash`, hashes)}`
        )) as unknown as { hash: string }[])
      : [];
    const seen = new Set(known.map((k) => k.hash));
    const fresh = r.items.filter((it) => !seen.has(itemHash(it.url))).slice(0, perSource);
    for (const it of fresh) pending.push({ sourceId: s.id, source: s.name, item: it, needsOg: r.via === "html" || !it.image });
    await db.execute(
      sql`UPDATE watch_sources SET last_fetched_at = now(), last_error = NULL, updated_at = now() WHERE id = ${s.id}`
    );
    results.push({ id: s.id, name: s.name, status: "ok", found: r.items.length, added: fresh.length, via: r.via });
  }

  // Open Graph for what needs it - a title better than a slug, a picture.
  const ogTargets = pending.filter((p) => p.needsOg);
  await runPool(ogTargets, FETCH_CONCURRENCY, async (p) => {
    if (Date.now() - t0 > deadlineMs) return;
    const page = await fetchText(p.item.url, 8_000);
    if (!page.ok) return;
    const og = parseOg(page.text, p.item.url);
    if (og.title && !/^(untitled|home|index)$/i.test(og.title)) p.item.title = og.title;
    if (og.image) p.item.image = og.image;
    if (og.description && !p.item.summary) p.item.summary = og.description;
  });

  // a.97: the "why" lines, in batches. The first live run sent 48 items in
  // one call and got 20 lines back - past ~20 the fast tier trails off and
  // omits the rest - while 135 items never reached a model at all. Batches
  // of NOTABLE_BATCH, up to NOTABLE_CALLS_MAX calls per run, inside the
  // deadline; what is left gets its line from {op:"describe"} or next week.
  const described = await describeBatches(
    pending.map((p) => ({ source: p.source, title: p.item.title, url: p.item.url, summary: p.item.summary })),
    (i, why) => {
      (pending[i] as PendingItem & { notable?: string }).notable = why;
    },
    () => Date.now() - t0 > deadlineMs
  );
  const model = described.model;

  let added = 0;
  for (const p of pending) {
    const notable = (p as PendingItem & { notable?: string }).notable ?? "";
    const r = (await db.execute(sql`
      INSERT INTO watch_items (source_id, title, url, hash, image, summary, notable, published_at)
      VALUES (${p.sourceId}, ${p.item.title.slice(0, 200)}, ${p.item.url}, ${itemHash(p.item.url)},
              ${p.item.image}, ${p.item.summary.slice(0, 300)}, ${notable}, ${p.item.publishedAt})
      ON CONFLICT (hash) DO NOTHING RETURNING id`)) as unknown as { id: number }[];
    if (r.length) added++;
  }
  return { sources: results, added, described: described.count, model, ms: Date.now() - t0, deadlineHit };
}

// ── The "why" lines, in batches ─────────────────────────────────────

export type Describable = { source: string; title: string; url: string; summary: string };

/**
 * Ask the fast tier for one line per item, NOTABLE_BATCH at a time, at most
 * NOTABLE_CALLS_MAX calls, stopping early when `pastDeadline` says so.
 * `onLine(index, why)` receives the line for items[index]. Returns how many
 * lines came back and which model wrote them.
 */
export async function describeBatches(
  items: Describable[],
  onLine: (index: number, why: string) => void,
  pastDeadline: () => boolean = () => false
): Promise<{ count: number; calls: number; model: string | null }> {
  let count = 0;
  let calls = 0;
  let model: string | null = null;
  if (!items.length) return { count, calls, model };
  const provider = getProvider();
  if (provider.id === "stub") return { count, calls, model };
  const starts: number[] = [];
  for (let start = 0; start < items.length && starts.length < NOTABLE_CALLS_MAX; start += NOTABLE_BATCH) starts.push(start);
  // a.98: one call of 16 takes ~26 s on the fast tier; 11 in a row is the
  // route cap. Four in flight - a weekly run's lines land in ~2 minutes.
  await runPool(starts, DESCRIBE_CONCURRENCY, async (start) => {
    if (pastDeadline()) return;
    const batch = items.slice(start, start + NOTABLE_BATCH);
    const numbered = batch.map((it, i) => ({ n: i + 1, ...it }));
    try {
      const reply = await provider.chat(
        NOTABLE_SYSTEM,
        [{ role: "user", content: `Items:\n${buildNotablePrompt(numbered)}` }],
        { tier: "fast", maxTokens: 2048 }
      );
      calls++;
      model = reply.model;
      const lines = parseNotable(reply.content);
      batch.forEach((_, i) => {
        const why = lines.get(i + 1);
        if (why) {
          onLine(start + i, why);
          count++;
        }
      });
    } catch (err) {
      calls++;
      console.error("watch: notable call failed", err);
    }
  });
  return { count, calls, model };
}

/** Give a line to stored items that have none - newest first. */
export async function describeMissing(limit = NOTABLE_BATCH * NOTABLE_CALLS_MAX): Promise<{ candidates: number; described: number; calls: number; model: string | null }> {
  if (!(await ensureWatchSchema())) return { candidates: 0, described: 0, calls: 0, model: null };
  const rows = (await db.execute(sql`
    SELECT i.id, s.name AS source, i.title, i.url, i.summary
    FROM watch_items i JOIN watch_sources s ON s.id = i.source_id
    WHERE i.notable = '' ORDER BY i.fetched_at DESC, i.id DESC
    LIMIT ${Math.max(1, Math.min(500, limit))}`)) as unknown as { id: number; source: string; title: string; url: string; summary: string }[];
  const updates: [number, string][] = [];
  const r = await describeBatches(rows, (i, why) => updates.push([rows[i].id, why]));
  for (const [id, why] of updates) await db.execute(sql`UPDATE watch_items SET notable = ${why} WHERE id = ${id}`);
  return { candidates: rows.length, described: updates.length, calls: r.calls, model: r.model };
}

// ── Status, due-gate, items ─────────────────────────────────────────

export async function watchStatus(): Promise<{
  sources: { total: number; enabled: number; errors: number; manual: number };
  items: number;
  saved: number;
  lastRunAt: string | null;
  due: boolean;
}> {
  const none = { sources: { total: 0, enabled: 0, errors: 0, manual: 0 }, items: 0, saved: 0, lastRunAt: null, due: true };
  if (!(await ensureWatchSchema())) return none;
  const s = (await db.execute(sql`
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE enabled AND kind <> 'manual')::int AS enabled,
           count(*) FILTER (WHERE last_error IS NOT NULL)::int AS errors,
           count(*) FILTER (WHERE kind = 'manual')::int AS manual,
           max(last_fetched_at) AS last
    FROM watch_sources`)) as unknown as { total: number; enabled: number; errors: number; manual: number; last: Date | string | null }[];
  const i = (await db.execute(
    sql`SELECT count(*)::int AS n, count(*) FILTER (WHERE saved)::int AS saved FROM watch_items`
  )) as unknown as { n: number; saved: number }[];
  const last = s[0]?.last ? new Date(s[0].last).toISOString() : null;
  return {
    sources: { total: s[0]?.total ?? 0, enabled: s[0]?.enabled ?? 0, errors: s[0]?.errors ?? 0, manual: s[0]?.manual ?? 0 },
    items: i[0]?.n ?? 0,
    saved: i[0]?.saved ?? 0,
    lastRunAt: last,
    due: isWatchDue(last),
  };
}

/** The pulse's question: is the weekly pass due? (No sources → not due.) */
export async function watchDue(): Promise<boolean> {
  if (!(await ensureWatchSchema())) return false;
  const s = (await db.execute(sql`
    SELECT count(*) FILTER (WHERE enabled AND kind <> 'manual')::int AS enabled, max(last_fetched_at) AS last
    FROM watch_sources`)) as unknown as { enabled: number; last: Date | string | null }[];
  if (!s[0] || s[0].enabled === 0) return false;
  return isWatchDue(s[0].last);
}

export async function listItems(opts: { limit?: number; sourceId?: number; sinceDays?: number; savedOnly?: boolean } = {}): Promise<WatchItem[]> {
  if (!(await ensureWatchSchema())) return [];
  const limit = Math.max(1, Math.min(200, opts.limit ?? 60));
  const rows = (await db.execute(sql`
    SELECT i.id, i.source_id, s.name AS source, s.category, i.title, i.url, i.image, i.summary, i.notable,
           i.published_at, i.fetched_at, i.saved
    FROM watch_items i JOIN watch_sources s ON s.id = i.source_id
    WHERE 1 = 1
      ${opts.sourceId ? sql`AND i.source_id = ${opts.sourceId}` : sql``}
      ${opts.sinceDays ? sql`AND i.fetched_at > now() - make_interval(days => ${Math.floor(opts.sinceDays)})` : sql``}
      ${opts.savedOnly ? sql`AND i.saved` : sql``}
    ORDER BY i.fetched_at DESC, i.id DESC
    LIMIT ${limit}`)) as unknown as {
    id: number; source_id: number; source: string; category: string; title: string; url: string; image: string | null;
    summary: string; notable: string; published_at: Date | string | null; fetched_at: Date | string; saved: boolean;
  }[];
  return rows.map((r) => ({
    id: r.id,
    sourceId: r.source_id,
    source: r.source,
    category: r.category,
    title: r.title,
    url: r.url,
    image: r.image,
    summary: r.summary,
    notable: r.notable,
    publishedAt: r.published_at ? new Date(r.published_at).toISOString() : null,
    fetchedAt: new Date(r.fetched_at).toISOString(),
    saved: r.saved,
  }));
}

export async function setItemSaved(id: number, saved: boolean): Promise<boolean> {
  if (!(await ensureWatchSchema())) return false;
  const r = (await db.execute(
    sql`UPDATE watch_items SET saved = ${saved} WHERE id = ${id} RETURNING id`
  )) as unknown as { id: number }[];
  return r.length > 0;
}
