import { describe, it, expect } from "vitest";
import {
  CANDIDATE_LIMIT,
  DIGEST_PICKS,
  DIGEST_SYSTEM,
  MIN_PICKS,
  VISION_BATCH,
  VISION_CALLS_MAX,
  VISION_SYSTEM,
  buildDigestQuestion,
  digestHtml,
  digestText,
  escapeHtml,
  isDigestDue,
  parseDigestReply,
  rankCandidates,
  type Candidate,
  type DigestPick,
} from "../watchdigest";

/**
 * a.99 - the digest's pure rules (build queue 3B). Each fails silently in
 * production: a candidate table one gallery fills alone, a council reply
 * read as empty, a due-gate that emails daily or never, an email whose
 * pictures do not render.
 */

function cand(n: number, over: Partial<Candidate> = {}): Candidate {
  return {
    id: n,
    source: "Godly",
    category: "gallery",
    title: `Item ${n}`,
    url: `https://x.com/i/${n}`,
    image: `https://x.com/img/${n}.jpg`,
    summary: "",
    notable: `line ${n}`,
    ...over,
  };
}

describe("rankCandidates", () => {
  it("caps any one source and keeps page order within the survivors", () => {
    const items = [1, 2, 3, 4, 5, 6].map((n) => cand(n));
    const out = rankCandidates(items, { perSource: 4, limit: 40 });
    expect(out.map((c) => c.id)).toEqual([1, 2, 3, 4]);
  });
  it("items with a thumbnail outrank items without one", () => {
    const items = [cand(1, { image: null }), cand(2), cand(3, { image: null, source: "Codrops" })];
    expect(rankCandidates(items).map((c) => c.id)).toEqual([2, 1, 3]);
  });
  it("respects the table limit", () => {
    const items = Array.from({ length: 60 }, (_, i) => cand(i + 1, { source: `s${i}` }));
    expect(rankCandidates(items, { limit: 10 })).toHaveLength(10);
  });
  it("the vision pass can read every candidate the table seats", () => {
    expect(VISION_BATCH * VISION_CALLS_MAX).toBeGreaterThanOrEqual(CANDIDATE_LIMIT);
  });
});

describe("buildDigestQuestion", () => {
  it("numbers items the way the parser expects them back, craft line first", () => {
    const q = buildDigestQuestion([
      cand(7, { craft: "Huge serif, one photo, nothing else." }),
      cand(8, { image: null, notable: "" , summary: "a summary"}),
    ]);
    expect(q).toContain("[1] Godly (gallery) · Item 7");
    expect(q).toContain("craft: Huge serif");
    expect(q).toContain("text: line 7");
    expect(q).toContain("[2] Godly (gallery) · Item 8");
    expect(q).toContain("(no thumbnail)");
    expect(q).toContain(`Pick the ${DIGEST_PICKS}`);
  });
});

describe("parseDigestReply", () => {
  const good = JSON.stringify({
    title: "Week 34",
    intro: "Restraint won this week.",
    picks: [1, 2, 3, 4, 5].map((n) => ({ n, why: `why number ${n} is worth stealing`, apply: `On orion.example.com: use ${n}` })),
  });

  it("reads the object out of prose, a fence and the council footer", () => {
    const raw = "Here is the digest.\n```json\n" + good + "\n```\n\n—\n*council · 5/5 seats · 2 rounds · DA grok-4: concur*";
    const d = parseDigestReply(raw, 40);
    expect(d).not.toBeNull();
    expect(d!.title).toBe("Week 34");
    expect(d!.picks).toHaveLength(5);
    expect(d!.picks[0].apply).toMatch(/orion.example/);
  });

  it("an em-dash inside the digest text is not the footer", () => {
    const withDash = good.replace("Restraint won this week.", "Restraint — not spectacle — won.");
    const d = parseDigestReply(withDash + "\n\n—\n*council · 4/5 seats*", 40);
    expect(d).not.toBeNull();
    expect(d!.intro).toContain("— not spectacle —");
  });

  it("backticks INSIDE a pick are not a fence (the a.105 forge defect, latent here)", () => {
    const ticked = good.replace(
      "why number 2 is worth stealing",
      "the ```code``` styling on the type specimens is worth stealing"
    );
    const d = parseDigestReply(ticked, 40);
    expect(d).not.toBeNull();
    expect(d!.picks).toHaveLength(5);
  });

  it("salvages a reply cut mid-array (the a.94 lesson)", () => {
    const cut = good.slice(0, good.lastIndexOf("},") + 1);
    const d = parseDigestReply(cut, 40);
    expect(d).not.toBeNull();
    expect(d!.picks.length).toBeGreaterThanOrEqual(MIN_PICKS);
  });

  it("drops duplicate and out-of-range picks, keeps at most five", () => {
    const raw = JSON.stringify({
      title: "t",
      intro: "i",
      picks: [
        { n: 1, why: "first pick worth stealing", apply: "On Acme: x" },
        { n: 1, why: "duplicate of the first", apply: "y" },
        { n: 99, why: "points past the table", apply: "z" },
        { n: 2, why: "second pick worth stealing", apply: "" },
        { n: 3, why: "third pick worth stealing", apply: "" },
        { n: 4, why: "fourth pick worth stealing", apply: "" },
        { n: 5, why: "fifth pick worth stealing", apply: "" },
        { n: 6, why: "sixth would be one too many", apply: "" },
      ],
    });
    const d = parseDigestReply(raw, 40);
    expect(d!.picks.map((p) => p.n)).toEqual([1, 2, 3, 4, 5]);
  });

  it("a full-width comma between fields does not sink the digest (session 39, live)", () => {
    // The model emitted ONE U+FF0C between "intro" and "picks". Seen on prod.
    const raw = good.replace('","picks"', '"，"picks"');
    expect(raw).toContain("，"); // the fixture really carries the defect
    const d = parseDigestReply(raw, 40);
    expect(d).not.toBeNull();
    expect(d!.picks).toHaveLength(5);
  });

  it("refuses a digest with fewer than the minimum picks", () => {
    const raw = JSON.stringify({ title: "t", intro: "i", picks: [{ n: 1, why: "only pick worth stealing", apply: "x" }] });
    expect(parseDigestReply(raw, 40)).toBeNull();
    expect(parseDigestReply("no json here at all", 40)).toBeNull();
  });
});

describe("isDigestDue - weekly, the morning after the collector", () => {
  const run = "2026-08-23T11:05:00Z";
  it("never collected → never due", () => {
    expect(isDigestDue(null, null, 100)).toBe(false);
  });
  it("collected, never digested, items waiting → due", () => {
    expect(isDigestDue(run, null, 183)).toBe(true);
  });
  it("digest newer than the last run → not due (this is what stops a daily email)", () => {
    expect(isDigestDue(run, "2026-08-24T08:00:00Z", 183)).toBe(false);
  });
  it("a fresh run after the last digest → due again", () => {
    expect(isDigestDue("2026-08-30T11:05:00Z", "2026-08-24T08:00:00Z", 60)).toBe(true);
  });
  it("a run that found almost nothing does not trigger a rerun of old picks", () => {
    expect(isDigestDue("2026-08-30T11:05:00Z", "2026-08-24T08:00:00Z", DIGEST_PICKS - 1)).toBe(false);
  });
});

describe("the email", () => {
  const picks: DigestPick[] = [
    {
      itemId: 9,
      title: 'Studio "K" <live>',
      url: "https://k.studio/?a=1&b=2",
      image: "https://cdn.k.studio/shot.jpg",
      source: "Godly",
      category: "gallery",
      why: "One column, huge type & a single photo.",
      apply: "On orion.example.com: the pricing page wants this restraint.",
    },
    {
      itemId: 10,
      title: "No picture",
      url: "https://p.example/x",
      image: null,
      source: "Codrops",
      category: "craft",
      why: "A scroll-linked mask reveal.",
      apply: "",
    },
  ];
  const d = { title: "Week 34 — restraint", intro: "Two things stood out.", picks, weekOf: "2026-08-24" };

  it("renders every pick's picture, link and apply line, escaped", () => {
    const html = digestHtml(d);
    expect(html).toContain('src="https://cdn.k.studio/shot.jpg"');
    expect(html).toContain("https://k.studio/?a=1&amp;b=2");
    expect(html).toContain("Studio &quot;K&quot; &lt;live&gt;");
    expect(html).toContain("One column, huge type &amp; a single photo.");
    expect(html).toContain("the pricing page wants this restraint");
    expect(html).toContain("/watch");
    // the no-picture pick still appears, without an img of its own
    expect(html.split("<img").length - 1).toBe(1);
  });

  it("the plain half carries the same picks for text-only clients", () => {
    const text = digestText(d);
    expect(text).toContain("1. Studio \"K\" <live> — https://k.studio/?a=1&b=2");
    expect(text).toContain("2. No picture");
    expect(text).toContain("ATLAS · Watch · week of 2026-08-24");
  });

  it("escapeHtml covers the four that matter", () => {
    expect(escapeHtml('<a href="x">&</a>')).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;");
  });
});

describe("the briefs", () => {
  it("the digest brief demands the Owner's voice, five picks, one surface per pick, JSON only", () => {
    expect(DIGEST_SYSTEM).toContain(`Exactly ${DIGEST_PICKS} picks`);
    expect(DIGEST_SYSTEM).toMatch(/the Owner's own voice/);
    expect(DIGEST_SYSTEM).toMatch(/no hype/);
    // Names the ONE web surface they actually own. The prompt used to assert they
    // "designs and builds websites" for clients, which is not their life at all -
    // they are a worker - and the model was told that on every digest.
    expect(DIGEST_SYSTEM).toContain("ATLAS itself");
    expect(DIGEST_SYSTEM).not.toContain("orion.example.com");
    // Was "the company's Instagram" - a surface they do not run. The brief
    // still has to demand ONE named surface per pick; it is just an honest one.
    expect(DIGEST_SYSTEM).toContain("the one surface they own");
    expect(DIGEST_SYSTEM).not.toContain("Acme");
    expect(DIGEST_SYSTEM).toMatch(/EXACTLY ONE JSON OBJECT/);
  });
  it("the vision brief asks for craft, not what the page sells", () => {
    expect(VISION_SYSTEM).toMatch(/Ignore what the page is selling/);
    expect(VISION_SYSTEM).toMatch(/under 30 words/);
    expect(VISION_SYSTEM).toMatch(/JSON array/);
  });
});
