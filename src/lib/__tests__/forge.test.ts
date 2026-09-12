import { describe, it, expect } from "vitest";
import {
  FORGE_MAX_PROPOSALS,
  MIN_EVIDENCE_NEW,
  buildForgeQuestion,
  parseForgeReplyDetailed,
  draftLooksLikeSkill,
  forgeDueFrom,
  pcSkillsCommand,
  parseForgeReply,
  proposalHash,
  salvageArrayItems,
  skillSlug,
  validProposal,
  zipSkillCommand,
  type ForgeMaterial,
  type ForgeProposal,
  SKILL_FORGE_DIR,
} from "../forge";

/**
 * a.103 - the Skill Forge's pure half. The parser carries every lesson the
 * Watch digest paid for (a.94: a cut reply is not an empty one; a.102: one
 * full-width comma from a model sank a complete digest) - and because a
 * forge proposal nests an evidence ARRAY inside each item, the a.94 trick
 * ("close the array after the last brace") cannot balance a cut reply, so
 * salvage here is a real scanner. These tests prove the scanner on exactly
 * the shapes production produced for the digest.
 */

const GOOD_DRAFT = [
  "---",
  "name: deploy-notes",
  "description: How the Owner wants deploy notes written - trigger on deploy, ship, release notes, and any request to summarize what went live.",
  "---",
  "",
  "# Deploy notes",
  "",
  "**Always name the version.** " + "Body of the skill. ".repeat(30),
].join("\n");

function proposal(over: Partial<ForgeProposal> = {}): ForgeProposal {
  return {
    kind: "new",
    name: "deploy-notes",
    title: "A deploy-notes skill for the three projects",
    case: "the Owner has asked for the same deploy summary shape in three sessions running; a skill would carry the format so every session stops re-deriving it and the notes stop drifting between projects.",
    evidence: [
      { quote: "write the deploy notes the way we did last time", source: "M12" },
      { quote: "the queue's format for the handoff zip", source: "L34" },
      { quote: "same three sections again please", source: "M56" },
    ],
    draft: GOOD_DRAFT,
    ...over,
  };
}

describe("skillSlug and proposalHash", () => {
  it("tames names into folder-safe slugs", () => {
    expect(skillSlug("Deploy Notes!")).toBe("deploy-notes");
    expect(skillSlug("  --Weird__name--  ")).toBe("weird-name");
    expect(skillSlug("ünïcode")).toBe("n-code");
    expect(skillSlug("!!!")).toBe("");
  });
  it("hashes are stable across case and punctuation, distinct across kind", () => {
    expect(proposalHash("new", "Deploy Notes")).toBe(proposalHash("new", "deploy-notes"));
    expect(proposalHash("new", "deploy-notes")).not.toBe(proposalHash("edit", "deploy-notes"));
  });
});

describe("draft and proposal validation", () => {
  it("accepts the house shape", () => {
    expect(draftLooksLikeSkill(GOOD_DRAFT)).toBe(true);
    expect(validProposal(proposal())).toBeNull();
  });
  it("rejects prose wearing a filename", () => {
    expect(draftLooksLikeSkill("Here is a great skill idea: do things well. ".repeat(20))).toBe(false);
    expect(draftLooksLikeSkill("---\nname: x\n---\nshort")).toBe(false);
    expect(draftLooksLikeSkill("---\ndescription: no name here\n---\n" + "body ".repeat(200))).toBe(false);
  });
  it("a new skill needs three quotes; an edit needs one", () => {
    const thin = proposal({ evidence: proposal().evidence.slice(0, MIN_EVIDENCE_NEW - 1) });
    expect(validProposal(thin)).toMatch(/evidence/);
    const edit = proposal({ kind: "edit", evidence: [proposal().evidence[0]] });
    expect(validProposal(edit)).toBeNull();
  });
  it("rejects a thin case and an unusable name", () => {
    expect(validProposal(proposal({ case: "too short" }))).toMatch(/case/);
    expect(validProposal(proposal({ name: "???" }))).toBe("name");
  });
});

describe("salvageArrayItems", () => {
  it("collects complete items and ignores the cut tail", () => {
    const cut = `[{"a":1,"list":[{"x":"}"}]},{"b":"two"},{"c":"cut here`;
    const items = salvageArrayItems(cut, 0);
    expect(items).toHaveLength(2);
    expect(JSON.parse(items[0]).list[0].x).toBe("}");
    expect(JSON.parse(items[1]).b).toBe("two");
  });
  it("stops at the array's own close", () => {
    const closed = `[{"a":1}] {"not":"an item"}`;
    expect(salvageArrayItems(closed, 0)).toHaveLength(1);
  });
  it("survives escapes inside strings", () => {
    const tricky = `[{"q":"she said \\"hi\\" {"}]`;
    const items = salvageArrayItems(tricky, 0);
    expect(items).toHaveLength(1);
    expect(JSON.parse(items[0]).q).toBe('she said "hi" {');
  });
});

describe("parseForgeReply", () => {
  const wrap = (p: ForgeProposal[]) => JSON.stringify({ proposals: p });

  it("parses a clean reply and a fenced one", () => {
    expect(parseForgeReply(wrap([proposal()]))).toHaveLength(1);
    expect(parseForgeReply("Here you go:\n```json\n" + wrap([proposal()]) + "\n```")).toHaveLength(1);
  });
  it("keeps the complete prefix of a reply cut mid-item (the a.94 shape)", () => {
    const full = wrap([proposal(), proposal({ name: "second-skill" })]);
    const cut = full.slice(0, full.lastIndexOf('{"kind"') + 40);
    const got = parseForgeReply(cut);
    expect(got).toHaveLength(1);
    expect(got[0].name).toBe("deploy-notes");
  });
  it("survives backticks INSIDE a draft (the a.105 defect, live in run 2)", () => {
    // Run 2's reply was perfect JSON whose draft contained a fenced code
    // block; the fence regex extracted between the backticks and the
    // parser reported "no proposals array found" on a complete answer.
    const withTicks = proposal({
      draft: GOOD_DRAFT + "\n\nExample:\n\n```bash\nnpm run verify\n```\n\nMore body after the fence.",
    });
    const got = parseForgeReply(wrap([withTicks]));
    expect(got).toHaveLength(1);
    expect(got[0].draft).toContain("npm run verify");
  });
  it("still strips a fence that actually wraps the reply", () => {
    const fenced = "```json\n" + wrap([proposal()]) + "\n```";
    expect(parseForgeReply(fenced)).toHaveLength(1);
  });
  it("normalises full-width comma and colon (the a.102 defect, live)", () => {
    const sick = wrap([proposal()]).replace('"title":', '"title"：').replace(',"case"', '，"case"');
    expect(parseForgeReply(sick)).toHaveLength(1);
  });
  it("drops invalid items, caps the count, survives garbage", () => {
    const mixed = wrap([proposal({ draft: "not a skill" }), proposal({ name: "kept" })]);
    const got = parseForgeReply(mixed);
    expect(got).toHaveLength(1);
    expect(got[0].name).toBe("kept");
    const many = wrap(
      Array.from({ length: 6 }, (_, i) => proposal({ name: `skill-${i}` }))
    );
    expect(parseForgeReply(many)).toHaveLength(FORGE_MAX_PROPOSALS);
    expect(parseForgeReply("no json here")).toEqual([]);
    expect(parseForgeReply("")).toEqual([]);
  });
  it("says WHY an item was rejected - a zero must be explainable (a.104)", () => {
    const d = parseForgeReplyDetailed(wrap([proposal({ draft: "not a skill" })]));
    expect(d.proposals).toHaveLength(0);
    expect(d.rejected).toHaveLength(1);
    expect(d.rejected[0].name).toBe("deploy-notes");
    expect(d.rejected[0].why).toMatch(/draft/);
    const none = parseForgeReplyDetailed("prose with no json");
    expect(none.rejected[0].why).toMatch(/no proposals array/);
    // A genuinely empty answer is NOT a rejection: zero means zero.
    const empty = parseForgeReplyDetailed('{"proposals":[]}');
    expect(empty.proposals).toHaveLength(0);
    expect(empty.rejected).toHaveLength(0);
  });
});

describe("the due rule", () => {
  const now = new Date("2026-08-23T12:00:00Z");
  it("never run means due; six days is not due; seven is", () => {
    expect(forgeDueFrom(null, now)).toBe(true);
    expect(forgeDueFrom(new Date("2026-08-18T12:00:00Z"), now)).toBe(false);
    expect(forgeDueFrom(new Date("2026-08-16T11:00:00Z"), now)).toBe(true);
  });
});

describe("the PC commands", () => {
  it("the skills listing points at the Windows skills cache and caps its own output", () => {
    const cmd = pcSkillsCommand();
    // %APPDATA%\Claude\..., not ~/Library/Application Support/Claude/...
    expect(cmd).toContain("$env:APPDATA/Claude/");
    expect(cmd).toContain("SKILL.md");
    expect(cmd).not.toContain("Application Support");
    // The 1200-per-file / 24000-total caps are the point of the command:
    // one enormous skill must not crowd out the rest.
    expect(cmd).toContain("1200");
    expect(cmd).toContain("24000");
  });
  it("the zip command quotes the path (Claude Projects has a space) and proves itself", () => {
    const cmd = zipSkillCommand("C:/Users/owner", "deploy-notes");
    // Quoted, because "Claude Projects" contains a space - the original reason
    // this test exists, and still the thing most likely to break.
    // Derived from SKILL_FORGE_DIR, which follows ATLAS_PROJECTS_DIR. Pinning
    // the literal here broke the build the moment that env var was set; what
    // matters is that the path is QUOTED, because it always contains a space.
    expect(cmd).toContain(`'C:/Users/owner/${SKILL_FORGE_DIR}'`);
    // Compress-Archive, because `zip` is not on a stock Windows box; it only
    // writes .zip, so the result is renamed to the .skill the installer wants.
    expect(cmd).toContain("Compress-Archive");
    expect(cmd).toContain("Move-Item");
    expect(cmd).toContain(".skill");
    expect(cmd).not.toContain("zip -X -r");
    expect(cmd).toContain("FORGE_ZIP_OK");
  });
});

describe("buildForgeQuestion", () => {
  it("labels every line with its id and carries all three blocks", () => {
    const m: ForgeMaterial = {
      ledger: [{ id: 7, project: "Atlas", kind: "decision", date: "2026-08-20", statement: "Chose the Work fold.", link: "/ledger" }],
      messages: [{ id: 9, at: "2026-08-21T10:00:00Z", content: "please   write it\nthe usual way" }],
      skills: "== preference\nname: preference",
    };
    const q = buildForgeQuestion(m);
    expect(q).toContain("L7 [Atlas 2026-08-20, decision] Chose the Work fold.");
    expect(q).toContain("M9 [2026-08-21] please write it the usual way");
    expect(q).toContain("<existing-skills>");
    expect(q).toContain("preference");
  });
});
