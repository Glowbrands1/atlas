import { describe, it, expect } from "vitest";
import {
  parseFeed,
  extractLinks,
  parseOg,
  humanizeSlug,
  itemHash,
  isWatchDue,
  parseNotable,
  buildNotablePrompt,
  discoverFeed,
  stripTags,
  absolutize,
  SEED_SOURCES,
  NOTABLE_SYSTEM,
  WEEK_MS,
} from "../watch";

/**
 * a.95 - Watch's pure rules (build queue 3A). Each fails silently in
 * production: a feed read as empty, a gallery whose links no longer match,
 * a thumbnail that never resolves, a due-gate that fires daily or never.
 */

const RSS = `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel><title>Minimal Gallery</title>
<item>
  <title>Studio &amp; Co &#8212; portfolio</title>
  <link>https://minimal.gallery/studio-co/</link>
  <pubDate>Thu, 21 Aug 2026 09:00:00 +0000</pubDate>
  <description><![CDATA[<p>A quiet <b>two-column</b> portfolio.</p><img src="https://minimal.gallery/img/studio.jpg">]]></description>
</item>
<item>
  <title>With media</title>
  <link>https://minimal.gallery/media/</link>
  <media:content url="https://cdn.example/m.jpg" medium="image"/>
  <description>plain</description>
</item>
<item><title>no link</title><description>x</description></item>
</channel></rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Journal</title>
  <entry>
    <title type="html">Neue Montreal in use</title>
    <link rel="alternate" type="text/html" href="https://pangrampangram.com/blogs/journal/neue-montreal"/>
    <link rel="self" href="https://pangrampangram.com/x.atom"/>
    <published>2026-08-20T12:00:00Z</published>
    <content type="html">&lt;p&gt;Grotesk on a grid.&lt;/p&gt;</content>
  </entry>
</feed>`;

describe("parseFeed", () => {
  it("reads RSS items with entities, CDATA, an inline image and a date", () => {
    const items = parseFeed(RSS);
    expect(items).toHaveLength(2);
    expect(items[0].title).toBe("Studio & Co — portfolio");
    expect(items[0].url).toBe("https://minimal.gallery/studio-co/");
    expect(items[0].image).toBe("https://minimal.gallery/img/studio.jpg");
    expect(items[0].summary).toBe("A quiet two-column portfolio.");
    expect(items[0].publishedAt).toBe("2026-08-21T09:00:00.000Z");
  });
  it("prefers media:content for the picture", () => {
    expect(parseFeed(RSS)[1].image).toBe("https://cdn.example/m.jpg");
  });
  it("reads Atom entries via the alternate link", () => {
    const [e] = parseFeed(ATOM);
    expect(e.url).toBe("https://pangrampangram.com/blogs/journal/neue-montreal");
    expect(e.title).toBe("Neue Montreal in use");
    expect(e.publishedAt).toBe("2026-08-20T12:00:00.000Z");
    expect(e.summary).toBe("Grotesk on a grid.");
  });
  it("returns nothing for HTML served where a feed was expected", () => {
    expect(parseFeed("<!DOCTYPE html><html><body><p>Not a feed</p></body></html>")).toEqual([]);
  });
  it("respects max", () => {
    expect(parseFeed(RSS, 1)).toHaveLength(1);
  });
});

describe("extractLinks", () => {
  const page = `<html><body>
    <a href="/sites/kononenko-architectural-bureau" class="x"><img src="data:..."/>preview</a>
    <a href="https://www.awwwards.com/sites/the-state-of-the-gallery?x=1#preview">preview</a>
    <a href='/sites/kononenko-architectural-bureau'>again</a>
    <a href="/websites/sites_of_the_day/">nav</a>
    <a href="/sites/cipher/collection">deeper</a>
    <a href="mailto:x@y.z">m</a>
  </body></html>`;
  it("keeps unique matching hrefs in page order, resolved and without fragments", () => {
    const links = extractLinks(page, "awwwards\\.com/sites/[^/?#]+$", "https://www.awwwards.com/websites/sites_of_the_day/");
    expect(links).toEqual(["https://www.awwwards.com/sites/kononenko-architectural-bureau"]);
  });
  it("an external-link pattern picks the galleries that link out (Dark Mode Design, GSAP)", () => {
    const p = `<a href="https://breeder.studio">Breeder</a><a href="https://www.darkmodedesign.com/about">About</a><a href="https://oxide.computer/">Oxide</a>`;
    expect(extractLinks(p, "^https?://(?!www\\.darkmodedesign\\.com)[^/]+/?$", "https://www.darkmodedesign.com/")).toEqual([
      "https://breeder.studio/",
      "https://oxide.computer/",
    ]);
  });
  it("a bad pattern yields nothing rather than throwing", () => {
    expect(extractLinks(page, "(", "https://x")).toEqual([]);
  });
});

describe("parseOg", () => {
  it("reads og tags in either attribute order and resolves the image", () => {
    const html = `<html><head><title>Fallback</title>
      <meta property="og:title" content="Kononenko &amp; Bureau" />
      <meta content="/og/k.jpg" property="og:image">
      <meta name="description" content="An architecture studio site.">
    </head></html>`;
    expect(parseOg(html, "https://www.awwwards.com/sites/k")).toEqual({
      title: "Kononenko & Bureau",
      image: "https://www.awwwards.com/og/k.jpg",
      description: "An architecture studio site.",
    });
  });
  it("falls back to <title> and returns nulls for what is missing", () => {
    expect(parseOg("<html><head><title> Just a title </title></head></html>")).toEqual({
      title: "Just a title",
      image: null,
      description: null,
    });
  });
});

describe("humanizeSlug / itemHash / absolutize / stripTags", () => {
  it("turns a slug into a title and a bare host into its name", () => {
    expect(humanizeSlug("https://www.awwwards.com/sites/kononenko-architectural-bureau")).toBe("Kononenko Architectural Bureau");
    expect(humanizeSlug("https://oxide.computer/")).toBe("oxide.computer");
    expect(humanizeSlug("https://x.com/website/visual_journal.html")).toBe("Visual Journal");
    expect(humanizeSlug("https://godly.website/i/zq9r41a-banknote-engraving-shader")).toBe("Banknote Engraving Shader");
    expect(humanizeSlug("https://h.com/sites/super-local")).toBe("Super Local");
  });
  it("hashes the same item the same way whatever the trailing slash or case", () => {
    expect(itemHash("https://A.com/x/")).toBe(itemHash("https://a.com/x"));
    expect(itemHash("https://a.com/x")).not.toBe(itemHash("https://a.com/y"));
  });
  it("absolutize resolves, drops fragments, refuses non-http", () => {
    expect(absolutize("/a#b", "https://h.com/p/")).toBe("https://h.com/a");
    expect(absolutize("javascript:alert(1)", "https://h.com")).toBeNull();
    expect(absolutize("&#x2F;q", "https://h.com")).toBe("https://h.com/q");
  });
  it("stripTags removes scripts and collapses whitespace", () => {
    expect(stripTags("<p>a</p><script>x()</script>\n  <b>b</b>")).toBe("a b");
  });
});

describe("discoverFeed", () => {
  it("finds the advertised feed and resolves it", () => {
    const html = `<head><link rel="alternate" type="application/rss+xml" title="Curated" href="/rss.xml"></head>`;
    expect(discoverFeed(html, "https://www.curated.design/")).toBe("https://www.curated.design/rss.xml");
    expect(discoverFeed("<head></head>", "https://x")).toBeNull();
  });
});

describe("isWatchDue - the weekly gate without a weekly cron", () => {
  const now = new Date("2026-08-23T11:00:00Z");
  it("never run → due", () => {
    expect(isWatchDue(null, now)).toBe(true);
  });
  it("ran six days ago → not due; eight days ago → due", () => {
    expect(isWatchDue(new Date(now.getTime() - 6 * 86400_000), now)).toBe(false);
    expect(isWatchDue(new Date(now.getTime() - 8 * 86400_000), now)).toBe(true);
  });
  it("the boundary is 6.5 days so a 6 AM daily pulse fires on the seventh day", () => {
    expect(isWatchDue(new Date(now.getTime() - WEEK_MS - 1), now)).toBe(true);
    expect(isWatchDue(new Date(now.getTime() - WEEK_MS + 1), now)).toBe(false);
  });
  it("garbage → due", () => {
    expect(isWatchDue("not a date", now)).toBe(true);
  });
});

describe("parseNotable / buildNotablePrompt", () => {
  it("maps item numbers to lines, tolerating a fence and prose", () => {
    const m = parseNotable('Here:\n```json\n[{"n":1,"why":"Giant serif over full-bleed photo; the nav disappears on scroll."},{"n":"2","why":"short"},{"n":3,"why":"Three-column grid with hairline rules, all type one size."}]\n```');
    expect(m.get(1)).toMatch(/^Giant serif/);
    expect(m.has(2)).toBe(false);
    expect(m.get(3)).toMatch(/hairline/);
  });
  it("salvages a cut array (the a.94 lesson)", () => {
    const m = parseNotable('[{"n":1,"why":"Monochrome palette, one accent orange."},{"n":2,"why":"Cut mid');
    expect(m.size).toBe(1);
    expect(m.get(1)).toMatch(/orange/);
  });
  it("numbers items the way the parser expects them back", () => {
    const p = buildNotablePrompt([{ n: 1, source: "Godly", title: "Cipher", url: "https://c.x", summary: "s" }]);
    expect(p).toContain("[1] Godly · Cipher");
    expect(p).toContain("https://c.x");
  });
  it("the brief asks for craft, one line, no invention", () => {
    expect(NOTABLE_SYSTEM).toMatch(/ONE line/);
    expect(NOTABLE_SYSTEM).toMatch(/never invent/i);
    expect(NOTABLE_SYSTEM).toMatch(/EVERY item/);
    expect(NOTABLE_SYSTEM).toMatch(/under 30 words/);
  });
});

describe("SEED_SOURCES - the s57 pick", () => {
  it("has 20 to 35 sources, unique urls, and a fetchable majority", () => {
    expect(SEED_SOURCES.length).toBeGreaterThanOrEqual(20);
    expect(SEED_SOURCES.length).toBeLessThanOrEqual(35);
    expect(new Set(SEED_SOURCES.map((s) => s.url)).size).toBe(SEED_SOURCES.length);
    const fetchable = SEED_SOURCES.filter((s) => s.kind !== "manual");
    expect(fetchable.length).toBeGreaterThanOrEqual(20);
  });
  it("every feed source names a feed, every html source a valid pattern, every manual one is off", () => {
    for (const s of SEED_SOURCES) {
      if (s.kind === "feed") expect(s.feedUrl, s.name).toMatch(/^https?:\/\//);
      if (s.kind === "html") {
        expect(s.pattern, s.name).toBeTruthy();
        expect(() => new RegExp(s.pattern!)).not.toThrow();
      }
      if (s.kind === "manual") expect(s.enabled, s.name).toBe(false);
      if (s.loginRequired) expect(s.kind, s.name).toBe("manual");
    }
  });
  it("covers every category the queue named", () => {
    const cats = new Set(SEED_SOURCES.map((s) => s.category));
    for (const c of ["gallery", "community", "craft", "motion", "type", "architecture", "social"]) expect(cats.has(c as never), c).toBe(true);
  });
});

describe("the known-hash lookup (a.96)", () => {
  it("renders as an IN list, not an array spread inside ANY()", async () => {
    const { PgDialect } = await import("drizzle-orm/pg-core");
    const { inArray, sql } = await import("drizzle-orm");
    const q = new PgDialect().sqlToQuery(sql`SELECT hash FROM watch_items WHERE ${inArray(sql`hash`, ["a", "b"])}`);
    expect(q.sql).toBe("SELECT hash FROM watch_items WHERE hash in ($1, $2)");
    expect(q.params).toEqual(["a", "b"]);
  });
});

describe("describeBatches (a.97)", () => {
  it("batches are small enough that the fast tier answers every line, and a run is bounded", async () => {
    const { NOTABLE_BATCH, NOTABLE_CALLS_MAX } = await import("../watch");
    expect(NOTABLE_BATCH).toBeLessThanOrEqual(20);
    expect(NOTABLE_BATCH * NOTABLE_CALLS_MAX).toBeGreaterThanOrEqual(180); // one weekly run's worth (26 sources × 8)
  });
  it("with nothing to describe it makes no call", async () => {
    const { describeBatches } = await import("../watch");
    const r = await describeBatches([], () => { throw new Error("should not be called"); });
    expect(r).toEqual({ count: 0, calls: 0, model: null });
  });
});
