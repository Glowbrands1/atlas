import { describe, it, expect, vi } from "vitest";
import { OWNER_POSSESSIVE } from "@/lib/owner";

/**
 * a.74 - first tests for the retrieval layer.
 *
 * retrieval.ts decides what ATLAS knows on every single turn, typed or spoken,
 * and had never been read by a test. The database arm needs Postgres; what
 * can be tested off it is exactly the part where a bug is silent:
 *
 *  - toTsQuery, the gatekeeper for full-text search. A tokenizer bug does
 *    not throw - it just quietly stops finding memories, which from outside
 *    looks like ATLAS forgetting.
 *  - the three render functions, whose output goes verbatim into the prompt.
 *    a.40 split them by CACHE STABILITY, and a.42 exists because one of them
 *    once rendered times in UTC - both properties are asserted here.
 */

vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/db/schema", () => ({
  projects: {}, projectEntries: {}, preferences: {},
  scheduleEvents: {}, scheduledPrompts: {}, memories: {}, googleAccounts: {},
}));
vi.mock("drizzle-orm", () => ({
  and: () => ({}), eq: () => ({}), gte: () => ({}), desc: () => ({}),
  sql: () => ({}),
}));
vi.mock("../embeddings", () => ({
  embeddingsConfigured: () => false,
  ensureEmbeddingSchema: async () => false,
  embed: async () => null,
  searchMemoriesByVector: async () => [],
  searchEntriesByVector: async () => [],
}));

const {
  toTsQuery,
  renderStableContext,
  renderRelevantContext,
  renderContext,
} = await import("../retrieval");

const { SHARED_CALENDAR_RULE } = await import("../calendar-owner");

type Ctx = import("../retrieval").AtlasContext;

const empty: Ctx = {
  preferences: [],
  projects: [],
  upcomingEvents: [],
  scheduledPrompts: [],
  relevantMemories: [],
  relevantEntries: [],
};

// ---------------------------------------------------------------- toTsQuery

describe("toTsQuery", () => {
  it("builds an OR of prefix matches", () => {
    expect(toTsQuery("acme deploy failed")).toBe(
      "acme:* | deploy:* | failed:*"
    );
  });

  it("is null for an empty or all-stopword message, so FTS is skipped, not broken", () => {
    // Null means "run no search". An empty-string ts_query would THROW inside
    // Postgres on every turn instead.
    expect(toTsQuery("")).toBeNull();
    expect(toTsQuery("   ")).toBeNull();
    expect(toTsQuery("what did you tell me about that")).toBeNull();
  });

  it("drops stopwords and keeps the words that carry the question", () => {
    const q = toTsQuery("what do you know about the acme demo");
    expect(q).toContain("acme:*");
    expect(q).toContain("demo:*");
    expect(q).not.toContain("what");
    expect(q).not.toContain("about");
    expect(q).not.toContain("the");
  });

  it("drops one- and two-letter tokens", () => {
    expect(toTsQuery("go to ny")).toBeNull();
    expect(toTsQuery("fly to denver")).toBe("fly:* | denver:*");
  });

  it("strips every character that could reach to_tsquery as syntax", () => {
    // ts_query has its own operators: & | ! ( ) : ' <->. Any of them
    // surviving into the string is a Postgres syntax error at runtime -
    // thrown MID-TURN, on whatever the Owner happened to type.
    const q = toTsQuery("it's the (weird) & risky:query !now <-> ok?");
    expect(q).not.toBeNull();
    for (const bad of ["&", "(", ")", "!", "<", ">", "'"]) {
      expect(q, bad + " must not survive").not.toContain(bad);
    }
    // and every token is exactly bare-word + the :* suffix it added itself -
    // a colon SURVIVING inside a token (risky:query:*) is a syntax error too
    for (const t of (q as string).split(" | ")) {
      expect(t).toMatch(/^[a-z0-9]+:\*$/);
    }
  });

  it("keeps digits - version numbers are things the Owner asks about", () => {
    expect(toTsQuery("alpha68 rollout")).toBe("alpha68:* | rollout:*");
  });

  it("caps the query at 24 tokens so a pasted document cannot become one", () => {
    const long = Array.from({ length: 60 }, (_, i) => "word" + i).join(" ");
    const q = toTsQuery(long) as string;
    expect(q.split(" | ")).toHaveLength(24);
  });

  it("lowercases, so case never decides whether a memory is found", () => {
    expect(toTsQuery("ACME Demo")).toBe("acme:* | demo:*");
  });
});

// ------------------------------------------------------------ the renderers

const MOMENT = new Date("2026-08-21T13:17:00Z"); // 8:17 AM Central, CDT

describe("renderStableContext", () => {
  it("is empty on an empty context - no headers over nothing", () => {
    expect(renderStableContext(empty)).toBe("");
  });

  it("renders each populated block under its own header", () => {
    const out = renderStableContext({
      ...empty,
      preferences: [{ category: "food", key: "coffee", value: "black" }],
      projects: [{ name: "Acme", status: "active", summary: "records" }],
      scheduledPrompts: [{ name: "Morning brief", cadence: "daily" }],
    });
    expect(out).toContain(`## ${OWNER_POSSESSIVE} preferences`);
    expect(out).toContain("- [food] coffee: black");
    expect(out).toContain("## Active projects");
    expect(out).toContain("- Acme (active): records");
    expect(out).toContain("## Standing scheduled prompts");
    expect(out).toContain("- Morning brief (daily)");
    expect(out).not.toContain("## Upcoming schedule");
  });

  it("renders schedule times in Central time and SAYS so - the a.42 property", () => {
    const out = renderStableContext({
      ...empty,
      upcomingEvents: [{ title: "Dentist", startsAt: MOMENT, notes: "", calendar: "", kind: "own" }],
    });
    expect(out).toContain("America/Chicago");
    expect(out).toContain("Dentist - Fri, Aug 21 at 8:17 AM");
    // The exact failure a.42 fixed: a UTC ISO string with a Z on the end.
    expect(out).not.toContain("13:17");
    expect(out).not.toContain("Z");
  });

  it("appends notes in parentheses only when there are notes", () => {
    const out = renderStableContext({
      ...empty,
      upcomingEvents: [
        { title: "A", startsAt: MOMENT, notes: "bring forms", calendar: "", kind: "own" },
        { title: "B", startsAt: MOMENT, notes: "", calendar: "", kind: "own" },
      ],
    });
    expect(out).toContain("(bring forms)");
    expect(out).not.toContain("B - Fri, Aug 21 at 8:17 AM (");
  });

  it("is deterministic - the cached prefix must be byte-stable between turns", () => {
    const ctx: Ctx = {
      ...empty,
      preferences: [{ category: "a", key: "b", value: "c" }],
      upcomingEvents: [{ title: "T", startsAt: MOMENT, notes: "n", calendar: "", kind: "own" }],
    };
    expect(renderStableContext(ctx)).toBe(renderStableContext(ctx));
  });

  // a.113 - whose calendar. The Owner's partner shares calendars named exactly
  // like theirs, and until this the block could not say which "Work" was whose.
  it("tags an event on a SHARED calendar and carries the rule for it", () => {
    const out = renderStableContext({
      ...empty,
      upcomingEvents: [
        { title: "Work", startsAt: MOMENT, notes: "", calendar: "Work", kind: "own" },
        { title: "Work", startsAt: MOMENT, notes: "", calendar: "Work", kind: "shared" },
      ],
    });
    const lines = out.split("\n").filter((l) => l.startsWith("- Work"));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("- Work - Fri, Aug 21 at 8:17 AM");
    expect(lines[1]).toContain('[SHARED calendar "Work"');
    expect(lines[1]).toMatch(/not .+'s\]$/);
    expect(out).toContain(SHARED_CALENDAR_RULE);
  });

  it("with only their own events the block reads exactly as before a.113 - no tag, no rule", () => {
    const out = renderStableContext({
      ...empty,
      upcomingEvents: [
        { title: "Dentist", startsAt: MOMENT, notes: "", calendar: "Appointments", kind: "own" },
      ],
    });
    expect(out.split("\n")).toContain("- Dentist - Fri, Aug 21 at 8:17 AM");
    expect(out).not.toContain("SHARED");
    expect(out).not.toContain(SHARED_CALENDAR_RULE);
  });

  it("marks a public feed without calling it anybody's, and without the shared rule", () => {
    const out = renderStableContext({
      ...empty,
      upcomingEvents: [
        { title: "Labor Day", startsAt: MOMENT, notes: "", calendar: "Holidays in United States", kind: "public" },
      ],
    });
    expect(out).toContain('[public calendar "Holidays in United States"]');
    expect(out).not.toContain("SHARED");
  });

  it("NEVER contains the per-message blocks - that is the whole a.40 split", () => {
    // A relevant memory leaking into the stable half would ride in the cached
    // prefix and invalidate it every turn - silently, at full price.
    const out = renderStableContext({
      ...empty,
      relevantMemories: [{ content: "SECRET-MEM", category: "x", importance: 9 }],
      relevantEntries: [{ project: "P", kind: "note", content: "SECRET-ENTRY" }],
    });
    expect(out).toBe("");
  });
});

describe("renderRelevantContext", () => {
  it("renders memories and entries, and only those", () => {
    const out = renderRelevantContext({
      ...empty,
      preferences: [{ category: "food", key: "coffee", value: "black" }],
      relevantMemories: [{ content: "the Owner ran S25", category: "work", importance: 7 }],
      relevantEntries: [{ project: "Atlas", kind: "decision", content: "beat door" }],
    });
    expect(out).toContain("## Relevant memories");
    expect(out).toContain("- [work] the Owner ran S25");
    expect(out).toContain("## Relevant project notes");
    expect(out).toContain("- [Atlas / decision] beat door");
    expect(out).not.toContain("preferences");
  });

  it("is empty when nothing was retrieved", () => {
    expect(renderRelevantContext(empty)).toBe("");
  });
});

describe("renderContext", () => {
  it("says so, in words, when there is no context at all", () => {
    // The one caller-visible fallback: an empty string in a prompt reads as
    // a bug; this reads as a fact.
    expect(renderContext(empty)).toBe("(No stored context yet.)");
  });

  it("joins the two halves stable-first", () => {
    const out = renderContext({
      ...empty,
      preferences: [{ category: "a", key: "k", value: "v" }],
      relevantMemories: [{ content: "m", category: "c", importance: 1 }],
    });
    expect(out.indexOf(`${OWNER_POSSESSIVE} preferences`)).toBeLessThan(
      out.indexOf("Relevant memories")
    );
  });
});
