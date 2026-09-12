import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * s08. The memory bug ATLAS reported on herself: "I'm holding five
 * near-duplicate facts about your name, two of which say you go by 'Pat' —
 * which you corrected."
 *
 * The consolidation pass had run nightly and reported success throughout. It
 * only ever looked at memories sharing their first 60 characters, so three
 * differently-worded facts about one subject were never candidates and were
 * never proposed for merging. These tests pin the two properties that failure
 * needed, so neither can be quietly undone:
 *
 *   1. Candidates are found by MEANING as well as by opening line.
 *   2. A two-row result is still worth resolving. The old floor of four
 *      dismissed a contradiction PAIR — "mention a contact's calendar" versus
 *      "exclude it entirely" — as "no duplicate clusters".
 */
const SRC = (...p: string[]) =>
  readFileSync(fileURLToPath(new URL("../../" + p.join("/"), import.meta.url)), "utf8");

const memdupe = SRC("lib", "memdupe.ts");
const learning = SRC("lib", "learning.ts");

describe("the duplicate net catches restatements, not just re-saves", () => {
  it("keeps the cheap prefix net", () => {
    expect(memdupe).toContain("left(lower(content), 60)");
  });

  it("adds a semantic net over the embeddings the app already keeps", () => {
    // pgvector's cosine distance operator, against the hnsw index
    // embeddings.ts creates. Without this the name cluster is invisible.
    expect(memdupe).toContain("<=>");
    expect(memdupe).toMatch(/a\.id < b\.id/);
  });

  it("is stricter about calling things duplicates than recall is about relevance", () => {
    // embeddings.ts uses 0.72 for "relevant to this query", which is loose
    // on purpose. Deactivating a memory is destructive, so the bar for
    // calling two memories duplicates has to be far tighter than recall.
    const dupe = Number(memdupe.match(/DUPE_DISTANCE = ([\d.]+)/)?.[1]);
    const recall = Number(SRC("lib", "embeddings.ts").match(/MAX_DISTANCE\s*=\s*([\d.]+)/)?.[1]);
    expect(dupe).toBeGreaterThan(0);
    expect(recall).toBeGreaterThan(0);
    expect(dupe).toBeLessThan(recall);
  });

  it("degrades to the prefix net alone when embeddings are off", () => {
    // No OpenAI key must not turn the whole pass into an error.
    expect(memdupe).toContain("if (!embeddingsConfigured()) return []");
    expect(memdupe).toMatch(/catch[\s\S]{0,400}return \[\]/);
  });

  it("never interpolates ids into raw SQL", () => {
    // The repo keeps sql.raw for catalog-read table names and nothing else.
    expect(memdupe).not.toContain("sql.raw");
    expect(memdupe).toContain("inArray(memories.id, ids)");
  });
});

describe("consolidation acts on what the wider net finds", () => {
  it("learning.ts asks memdupe for candidates instead of running its own query", () => {
    expect(learning).toContain("findDuplicateCandidates()");
    expect(learning).not.toContain("GROUP BY 1 HAVING count(*) > 1");
  });

  it("a two-row contradiction pair is no longer dismissed", () => {
    expect(learning).toContain("all.length < 2");
    expect(learning).not.toContain("all.length < 4");
  });

  it("the model is told which version is newer", () => {
    // Superseding is a judgement about which copy is current, and ids stop
    // being chronological the moment a merged row is inserted.
    expect(learning).toMatch(/\$\{m\.updated\}/);
    expect(learning).toContain("id|updated|category|importance|content");
  });

  it("the prompt resolves contradictions rather than preserving both sides", () => {
    expect(learning).toContain("CONTRADICTIONS ARE THE POINT");
    expect(learning).toMatch(/LATER date wins/);
    // The specific wrong answer: a merged memory that keeps the overruled
    // instruction alongside the correction.
    expect(learning).toMatch(/Never write a merged memory that preserves both sides/);
  });

  it("still refuses to merge unrelated facts", () => {
    // Widening the net must not widen the remit.
    expect(learning).toMatch(/Never merge unrelated facts/);
  });
});
