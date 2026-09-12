import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Archiving a project must mean archived EVERYWHERE.
 *
 * Acme and Orion are starter-kit fiction — Owner's own questionnaire answer
 * was that they do not know what they are — so they were archived. The stable
 * context obeyed that immediately: "Active projects" listed only the two real
 * ones. But the lexical arm joined `project_entries` to `projects` without
 * looking at status, so the seeded entry
 *
 *   "Acme registered in ATLAS at project creation. The Owner to brief ATLAS
 *    on specifics."
 *
 * kept being retrieved. Asked to name their projects, ATLAS answered with the
 * two real ones "plus Acme and Orion, which are registered but still waiting
 * on your brief" — quoting the seeded entry almost verbatim, about projects
 * that do not exist.
 *
 * That is the shape worth guarding: not a crash, but a confident statement
 * about the Owner's life built from data that was supposed to be retired.
 * A partial archive is worse than none, because the UI says it worked.
 *
 * Asserted against the source rather than a live database so it runs anywhere
 * — the query is one line and the point is that the status filter is IN it.
 */
const RETRIEVAL = readFileSync(join(process.cwd(), "src", "lib", "retrieval.ts"), "utf8");

describe("archived projects stay out of the prompt", () => {
  it("filters project entries by the parent project's status", () => {
    const entriesQuery = RETRIEVAL.slice(
      RETRIEVAL.indexOf("from(projectEntries)"),
      RETRIEVAL.indexOf("from(projectEntries)") + 900
    );
    expect(entriesQuery).toContain("innerJoin(projects");
    expect(entriesQuery).toMatch(/status[\s\S]*<>\s*'archived'/);
  });

  it("still filters entries by the search query, not just by status", () => {
    // The fix must narrow the result set, never widen it: dropping the
    // full-text predicate would put every entry into every prompt.
    const entriesQuery = RETRIEVAL.slice(
      RETRIEVAL.indexOf("from(projectEntries)"),
      RETRIEVAL.indexOf("from(projectEntries)") + 900
    );
    expect(entriesQuery).toContain("to_tsquery");
    expect(entriesQuery).toContain("to_tsvector");
  });

  it("only ACTIVE projects reach the stable context", () => {
    // The half that was already correct, pinned so it stays that way.
    expect(RETRIEVAL).toMatch(/projects\.status[^\n]*['"]active['"]|eq\(projects\.status,\s*["']active["']\)/);
  });
});
