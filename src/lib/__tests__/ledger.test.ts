import { describe, it, expect } from "vitest";
import {
  projectFor,
  isForbiddenPath,
  isLedgerFile,
  parseExtraction,
  entryHash,
  locateLine,
  buildLink,
  unwrapPc,
  parsePcListing,
  parsePcRead,
  pcWalkCommand,
  pcReadCommand,
  MAX_ENTRIES_PER_DOC,
  ftsQuery,
  formatHitsForChair,
  CHAIR_SYSTEM,
  openOnPcCommand,
  type LedgerHit,
  PROJECT_ROOT,
} from "../ledger";

/**
 * a.88 - the Ledger's pure rules. Each of these fails SILENTLY in
 * production: a wrong project label, a case file read, a model reply folded
 * as zero entries, a quote that never links. None throws, none trips a gate.
 */

describe("projectFor", () => {
  it("reads the project from the Claude Projects path", () => {
    expect(projectFor("/Users/owner/Documents/Claude Projects/Acme/06_x__CURRENT/handoff.md")).toBe("Acme");
    expect(projectFor("/Users/owner/Documents/Claude Projects/Orion/04_live/APP_CHANGELOG.md")).toBe("Orion");
    expect(projectFor("/Users/owner/Documents/Claude Projects/Atlas/_CURRENT.md")).toBe("Atlas");
    expect(projectFor("/Users/owner/Documents/Claude Projects/Orbit/_CURRENT.md")).toBe("Orbit");
  });
  it("labels Acme Workspace as Acme", () => {
    expect(projectFor("/Users/owner/Documents/Acme Workspace/CHANGELOG.md")).toBe("Acme");
  });
  it("classifies Project docs by name, defaulting to Atlas", () => {
    expect(projectFor("claude/acme-dossier.md")).toBe("Acme");
    expect(projectFor("claude/handoff-s54.md")).toBe("Atlas");
    expect(projectFor("claude/queue.md")).toBe("Atlas");
  });
});

describe("isForbiddenPath - the Acme rule", () => {
  it("refuses anything under a case or client folder", () => {
    expect(isForbiddenPath("/x/Acme/cases/1234/notes.md")).toBe(true);
    expect(isForbiddenPath("/x/Acme/case/notes.md")).toBe(true);
    expect(isForbiddenPath("/x/Acme/case-0042/ledger.md")).toBe(true);
    expect(isForbiddenPath("/x/Acme/clients/acme/_CURRENT.md")).toBe(true);
    expect(isForbiddenPath("C:\\Acme\\Cases\\x.md")).toBe(true);
  });
  it("refuses database and secret files whatever the folder", () => {
    expect(isForbiddenPath("/x/Acme/acme.sqlite")).toBe(true);
    expect(isForbiddenPath("/x/Acme/.env")).toBe(true);
  });
  it("allows ledgers and changelogs, including words that merely contain 'case'", () => {
    expect(isForbiddenPath("/x/Acme/06__CURRENT/handoff-for-next-chat.md")).toBe(false);
    expect(isForbiddenPath("/x/Acme/Acme_S40_Report_showcase.md")).toBe(false);
    expect(isForbiddenPath("/x/Acme/compliance-pack/LEDGER-2026.md")).toBe(false);
    expect(isForbiddenPath("claude/acme-dossier.md")).toBe(false);
  });
});

describe("isLedgerFile", () => {
  it("recognises the ledger shapes named in the build queue", () => {
    for (const f of [
      "/p/_CURRENT.md",
      "/p/LEDGER-2026-08.md",
      "/p/APP_CHANGELOG.md",
      "/p/APP_CURRENT_STATE.md",
      "/p/handoff-for-next-chat.md",
      "/p/Acme_S41_Report_live.md",
      "/p/RECOVERY_README.md",
      "/p/Atlas/07_2026-08-23__ledger-sources__CURRENT/claude/handoff-s54.md",
    ])
      expect(isLedgerFile(f), f).toBe(true);
  });
  it("ignores everything else", () => {
    expect(isLedgerFile("/p/README.md")).toBe(false);
    expect(isLedgerFile("/p/src/app/page.tsx")).toBe(false);
    expect(isLedgerFile("/p/notes.md")).toBe(false);
  });
});

describe("parseExtraction", () => {
  const good = `[{"date":"2026-08-22","kind":"decision","statement":"Atlas: Memory and Status moved under Settings (the Owner's call).","quote":"Memory | top-level | → under Settings (the Owner's call)"}]`;
  it("parses a bare array", () => {
    const r = parseExtraction(good);
    expect(r).toHaveLength(1);
    expect(r[0].kind).toBe("decision");
    expect(r[0].date).toBe("2026-08-22");
  });
  it("parses a fenced block with prose around it", () => {
    const r = parseExtraction("Here you go:\n```json\n" + good + "\n```\nDone.");
    expect(r).toHaveLength(1);
  });
  it("returns nothing - not a guess - on junk", () => {
    expect(parseExtraction("")).toEqual([]);
    expect(parseExtraction("I could not find any decisions.")).toEqual([]);
    expect(parseExtraction("[{broken")).toEqual([]);
    expect(parseExtraction('{"statement":"not an array"}')).toEqual([]);
  });
  it("drops items without a usable statement and never invents a date", () => {
    const r = parseExtraction(
      '[{"statement":"short"},{"statement":"A real statement about Orion.","date":"yesterday","kind":"ruling"},{"statement":"Another real statement.","date":"2026-13-40"}]'
    );
    expect(r).toHaveLength(2);
    expect(r[0].date).toBeNull();
    expect(r[0].kind).toBe("statement");
    expect(r[1].date).toBeNull();
  });
  it("salvages the complete prefix of a truncated reply (a.94, seen live on queue.md)", () => {
    const items =
      '[{"statement":"Atlas: the first complete decision statement.","kind":"decision"},' +
      '{"statement":"Atlas: the second complete decision statement.","kind":"decision"},' +
      '{"statement":"Atlas: the third statement that got cut mid-sen';
    const r = parseExtraction(items);
    expect(r).toHaveLength(2);
    expect(r[1].statement).toMatch(/second complete/);
    // still nothing invented from pure junk
    expect(parseExtraction("[{broken")).toEqual([]);
  });
  it("caps the number of entries from one document", () => {
    const many = JSON.stringify(
      Array.from({ length: MAX_ENTRIES_PER_DOC + 20 }, (_, i) => ({ statement: `Statement number ${i} about Atlas.` }))
    );
    expect(parseExtraction(many)).toHaveLength(MAX_ENTRIES_PER_DOC);
  });
});

describe("entryHash", () => {
  it("folds case, punctuation and whitespace so the same decision dedupes", () => {
    const a = entryHash("Atlas", "Memory moved under Settings.");
    expect(entryHash("atlas", "memory   MOVED under settings")).toBe(a);
    expect(entryHash("Acme", "Memory moved under Settings.")).not.toBe(a);
    expect(entryHash("Atlas", "Status moved under Settings.")).not.toBe(a);
  });
});

describe("locateLine + buildLink", () => {
  const doc = "# Title\n\nline three has the quote\nfour\n";
  it("finds the 1-based line of a verbatim quote", () => {
    expect(locateLine(doc, "line three has the quote")).toBe(3);
  });
  it("falls back to the quote's head when the model trimmed its tail", () => {
    const long = "a\nb\n" + "x".repeat(50) + " more words here\n";
    expect(locateLine(long, "x".repeat(50) + " more words ALTERED")).toBe(3);
  });
  it("returns null rather than a wrong line", () => {
    expect(locateLine(doc, "never in the document")).toBeNull();
    expect(locateLine(doc, "")).toBeNull();
  });
  it("builds a link per origin", () => {
    expect(buildLink("doc", "claude/handoff-s54.md", 3)).toBe("project-doc://claude/handoff-s54.md#L3");
    expect(buildLink("council", "council:17", null)).toBe("/learning?session=17");
    expect(buildLink("pc", "/Users/owner/Documents/Claude Projects/Atlas/_CURRENT.md", 2)).toBe(
      "file:///Users/owner/Documents/Claude%20Projects/Atlas/_CURRENT.md#L2"
    );
  });
});

describe("unwrapPc - every shape the helper has answered with", () => {
  it("takes the first string field it knows", () => {
    expect(unwrapPc('{"ok":true,"stdout":"hi"}').text).toBe("hi");
    expect(unwrapPc('{"ok":true,"output":"hi"}').text).toBe("hi");
    expect(unwrapPc('{"ok":true,"result":"hi"}').text).toBe("hi");
    expect(unwrapPc('"bare"').text).toBe("bare");
    expect(unwrapPc("plain text").text).toBe("plain text");
  });
  it("digs into the shell daemon's nested {result:{code,stdout,stderr}} (seen live, s55)", () => {
    const r = unwrapPc('{"ok":true,"result":{"code":0,"stdout":"123\\t456\\t/a/_CURRENT.md\\n","stderr":""}}');
    expect(r.ok).toBe(true);
    expect(r.text).toBe("123\t456\t/a/_CURRENT.md\n");
    const bad = unwrapPc('{"ok":true,"result":{"code":1,"stdout":"","stderr":"find: no such file"}}');
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/no such file/);
  });
  it("carries a refusal through as not ok", () => {
    const r = unwrapPc('{"ok":false,"error":"helper not connected"}');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not connected/);
    expect(unwrapPc("").ok).toBe(false);
  });
});

describe("PC listing and read", () => {
  it("parses stat lines, keeps ledger files and drops forbidden or unknown ones", () => {
    const text =
      "10\t1700000000\t/a/Claude Projects/Acme/cases/1/LEDGER-x.md\n" +
      "20\t1700000001\t/a/Claude Projects/Acme/06__CURRENT/_CURRENT.md\n" +
      "30\t1700000002\t/a/Claude Projects/Orion/README.md\n" +
      "garbage line\n";
    const r = parsePcListing(text);
    expect(r).toHaveLength(1);
    expect(r[0]).toEqual({ path: "/a/Claude Projects/Acme/06__CURRENT/_CURRENT.md", size: 20, mtime: 1700000001000 });
    expect(parsePcListing("not a listing")).toEqual([]);
  });
  it("still accepts the a.88 JSON array shape", () => {
    const r = parsePcListing('[{"path":"/a/Claude Projects/Atlas/_CURRENT.md","size":1,"mtime":2},{"path":123}]');
    expect(r).toHaveLength(1);
  });
  it("reads the file after the sentinel, and tolerates the older shapes", () => {
    expect(parsePcRead("ATLAS_READ_OK\n# hello\n")).toBe("# hello\n");
    expect(parsePcRead("ATLAS_READ_OK\n{\"looks\":\"like json\"}")).toBe('{"looks":"like json"}');
    expect(parsePcRead('{"content":"# hello\\n"}')).toBe("# hello\n");
    expect(parsePcRead("# hello")).toBe("# hello");
    expect(parsePcRead("")).toBeNull();
  });
  it("builds PowerShell commands with no node, that survive the project path's space and quotes", () => {
    const walk = pcWalkCommand();
    // Derived from PROJECT_ROOT, which ATLAS_PROJECTS_DIR can move. What must
    // hold is that the root is QUOTED - every real value contains a space.
    expect(walk.startsWith(`Get-ChildItem -LiteralPath "$HOME/${PROJECT_ROOT}"`)).toBe(true);
    expect(walk).not.toContain("stat -f"); // BSD-only; gone with the port
    expect(walk).not.toContain("node ");
    // parsePcListing multiplies the second field by 1000, so the walk MUST emit
    // seconds. Asserted explicitly because emitting ms here would put every
    // mtime 1000x into the future and nothing else would notice.
    expect(walk).toContain("TotalSeconds");
    expect(walk).toContain("[char]9"); // tab-separated, the parser's contract

    // Single quotes: PowerShell expands nothing inside them, so $c stays
    // literal and a double quote in a filename is harmless. Only the single
    // quote needs escaping, by doubling.
    const read = pcReadCommand("C:/Users/owner/Claude Projects/a \"b\" $c's.md");
    expect(read.startsWith("Write-Output 'ATLAS_READ_OK'; Get-Content -LiteralPath '")).toBe(true);
    expect(read).toContain("a \"b\" $c''s.md");
    expect(read.endsWith("' -Raw -Encoding UTF8")).toBe(true);
  });
});

/**
 * a.92 - the view's pure rules (item 2B). The two-tier chair retrieval, the
 * chair's brief with the spot-check caveats in it, and the open-on-PC
 * command per origin - including the rule that a forbidden path opens
 * NOTHING, however it got into the table.
 */

describe("ftsQuery - the two gears", () => {
  it("demands every token in all mode, any token in any mode", () => {
    expect(ftsQuery("roster view spillage")).toBe("roster:* & view:* & spillage:*");
    expect(ftsQuery("roster view spillage", "any")).toBe("roster:* | view:* | spillage:*");
  });
  it("folds punctuation and drops single letters, like the search box always has", () => {
    expect(ftsQuery('what did I decide about "backups"?')).toBe(
      "what:* & did:* & decide:* & about:* & backups:*"
    );
    expect(ftsQuery("a ? !")).toBe("");
    expect(ftsQuery("")).toBe("");
  });
});

describe("chair mode - the brief and the reading list", () => {
  const hits: LedgerHit[] = [
    {
      id: 7,
      project: "Acme",
      kind: "decision",
      date: "2026-08-20",
      statement: "The roster view was collapsed by default.",
      quote: "collapsed by default",
      link: "file:///x",
      source: "Acme/_CURRENT.md",
    },
    {
      id: 9,
      project: "Atlas",
      kind: "open",
      date: null,
      statement: "Left open: the fold.",
      quote: "",
      link: "/learning?session=3",
      source: "Council session 3",
    },
  ];
  it("numbers the records in order, with date, kind, quote and source", () => {
    const s = formatHitsForChair(hits);
    expect(s).toContain("[1] 2026-08-20 · Acme · decision · The roster view was collapsed by default.");
    expect(s).toContain('quote: "collapsed by default"');
    expect(s).toContain("[2] undated · Atlas · open · Left open: the fold.");
    expect(s).toContain("source: Acme/_CURRENT.md");
  });
  it("briefs the chair on the extraction's known quirks and against invention", () => {
    expect(CHAIR_SYSTEM).toMatch(/DOCUMENT was written/);
    expect(CHAIR_SYSTEM).toMatch(/same decision recorded twice/);
    expect(CHAIR_SYSTEM).toMatch(/Never invent/);
    expect(CHAIR_SYSTEM).toMatch(/say so plainly/);
  });
});

describe("openOnPcCommand", () => {
  it("opens a pc entry's own file, quoted, revealing in File Explorer when nothing claims .md (a.93, seen live)", () => {
    const c = openOnPcCommand("pc", 'C:/Users/owner/Documents/Claude Projects/Atlas/a "b".md');
    // Two arms, same as the macOS original: try to open it with whatever is
    // registered, and if nothing claims .md, reveal it in File Explorer.
    expect(c).toContain("Start-Process");
    expect(c).toContain("explorer.exe /select,");
    expect(c).toContain('a "b".md');
    expect(c).not.toContain("open -R");
  });
  it("opens a doc entry's mirror copy, resolving the current mirror folder at run time", () => {
    const c = openOnPcCommand("doc", "claude/handoff-s54.md");
    // Resolved by glob at run time, so the next mirror version needs no code change.
    expect(c).toContain("*ledger-sources*__CURRENT");
    expect(c).toContain("claude\\handoff-s54.md"); // relative path, Windows separators
    expect(c).toContain("Start-Process");
    expect(c).toContain("explorer.exe /select,");
  });
  it("opens nothing for council entries or forbidden paths", () => {
    expect(openOnPcCommand("council", "council:3")).toBeNull();
    expect(openOnPcCommand("pc", "/x/Acme/cases/1/LEDGER-x.md")).toBeNull();
    expect(openOnPcCommand("doc", "cases/notes.md")).toBeNull();
  });
});
