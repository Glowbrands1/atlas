import { describe, it, expect } from "vitest";
import {
  applyRulings,
  buildCouncilView,
  formatMs,
  isInternalSeat,
  parseObjections,
  parseSteelman,
  seatName,
  stripPrefixes,
  type TurnRow,
} from "../council-view";
import { DA_PREFIX, DA_SKIP_PREFIX, DA_SPEAKER, DA_LATE_PREFIX } from "../councilrecord";

/**
 * The reader that turns a flat table of rows back into a session.
 *
 * The interesting failures are all silent. A chair note attached to the wrong
 * round, a deferred objection quietly dropped, a prefix left on the page, an
 * old session losing its structure because it predates the `round` column —
 * none of them throw. They just make the record say something that did not
 * happen, on the one screen whose entire job is showing what did.
 */

let nextId = 1;
const row = (over: Partial<TurnRow> = {}): TurnRow => ({
  id: over.id ?? nextId++,
  speaker: "openai",
  model: "gpt-x",
  role: "advisor",
  content: "a position",
  ok: true,
  ms: null,
  round: null,
  ...over,
});

describe("stripPrefixes — the storage format never reaches the page", () => {
  it("pulls the round out of a discussion turn", () => {
    expect(stripPrefixes("[round 3] we disagree")).toEqual({
      text: "we disagree",
      round: 3,
      late: false,
    });
  });

  it("pulls the round out of a chair note", () => {
    expect(stripPrefixes("[chair, after round 2] two tensions remain")).toEqual({
      text: "two tensions remain",
      round: 2,
      late: false,
    });
  });

  it("handles the stacked late + da prefixes, in that order", () => {
    // The writer emits "[late] " first and then "[da] ". Reading them in the
    // wrong order leaves "[da] " on the page and loses the late flag.
    const out = stripPrefixes(DA_LATE_PREFIX + DA_PREFIX + "STEELMAN: the case");
    expect(out.late).toBe(true);
    expect(out.text).toBe("STEELMAN: the case");
  });

  it("strips the rebuttal, skip and revision prefixes", () => {
    expect(stripPrefixes("[rebuttal] 1 | accept | fair").text).toBe("1 | accept | fair");
    expect(stripPrefixes(DA_SKIP_PREFIX + "solo mode").text).toBe("solo mode");
    expect(stripPrefixes("[revised under challenge] do X instead").text).toBe(
      "do X instead"
    );
  });

  it("leaves an unprefixed position alone and reports no round", () => {
    expect(stripPrefixes("my independent position")).toEqual({
      text: "my independent position",
      round: null,
      late: false,
    });
  });

  it("does not eat text that merely looks like a prefix", () => {
    expect(stripPrefixes("the [round table] metaphor").text).toBe(
      "the [round table] metaphor"
    );
  });
});

describe("rounds", () => {
  it("groups positions into round 1 and discussion into its own round", () => {
    const view = buildCouncilView([
      row({ speaker: "openai", content: "position A", round: 1 }),
      row({ speaker: "xai", content: "position B", round: 1 }),
      row({ speaker: "chair", content: "[chair, after round 1] resolve X", round: 1 }),
      row({ speaker: "openai", content: "[round 2] conceding X", round: 2 }),
      row({ speaker: "xai", content: "[round 2] holding on Y", round: 2 }),
    ]);
    expect(view.rounds.map((r) => r.number)).toEqual([1, 2]);
    expect(view.rounds[0].turns).toHaveLength(2);
    expect(view.rounds[0].turns.every((t) => t.kind === "position")).toBe(true);
    expect(view.rounds[1].turns.every((t) => t.kind === "discussion")).toBe(true);
  });

  it("attaches a chair note to the round it CLOSED, not the one after", () => {
    // Off by one here reads as the chair answering a discussion it has not
    // seen yet, which is a claim about the process that is simply untrue.
    const view = buildCouncilView([
      row({ speaker: "openai", content: "p", round: 1 }),
      row({ speaker: "chair", content: "[chair, after round 1] agenda", round: 1 }),
      row({ speaker: "openai", content: "[round 2] d", round: 2 }),
    ]);
    expect(view.rounds[0].chair?.content).toBe("agenda");
    expect(view.rounds[1].chair).toBeNull();
  });

  it("keeps the chair OUT of the seat list — it is ATLAS, not an advisor", () => {
    const view = buildCouncilView([
      row({ speaker: "openai", content: "p", round: 1 }),
      row({ speaker: "chair", content: "[chair, after round 1] agenda", round: 1 }),
    ]);
    expect(view.seats.map((s) => s.key)).toEqual(["openai"]);
  });

  it("reads an OLD session that has no round column, from the prefix alone", () => {
    // Every session recorded before the timing migration is this shape. If
    // the fallback breaks, the whole history collapses into one round.
    const view = buildCouncilView([
      row({ speaker: "openai", content: "position", round: null }),
      row({ speaker: "openai", content: "[round 2] discussion", round: null }),
      row({ speaker: "openai", content: "[round 3] more", round: null }),
    ]);
    expect(view.rounds.map((r) => r.number)).toEqual([1, 2, 3]);
  });

  it("prefers the column over the prefix when they disagree", () => {
    // A parse is not a fact. If someone ever backfills badly, the column wins.
    const view = buildCouncilView([
      row({ speaker: "openai", content: "[round 9] text", round: 2 }),
    ]);
    expect(view.rounds[0].number).toBe(2);
  });
});

describe("seats", () => {
  const rows = [
    row({ id: 1, speaker: "openai", model: "gpt-x", content: "p", round: 1, ms: 900 }),
    row({ id: 2, speaker: "openai", model: "gpt-x", content: "[round 2] d", round: 2, ms: 1500 }),
    row({ id: 3, speaker: "mistral", model: "mistral-l", content: "p", round: 1, ms: 7700 }),
    row({ id: 4, speaker: "xai", model: "?", content: "seat error: 401 no key", round: 1, ok: false, ms: 120 }),
  ];

  it("sums and peaks each seat's time, and orders slowest first", () => {
    const view = buildCouncilView(rows);
    const byKey = Object.fromEntries(view.seats.map((s) => [s.key, s]));
    expect(byKey.openai.totalMs).toBe(2400);
    expect(byKey.openai.slowestMs).toBe(1500);
    expect(byKey.openai.turns).toBe(2);
    // 7.7s is the real measured number that drove this app's DA budget. It
    // must be visible, not hidden behind a spinner.
    expect(byKey.mistral.slowestMs).toBe(7700);
    expect(view.seats[0].key).toBe("mistral");
  });

  it("records a failed seat with its reason and does not count it as a turn", () => {
    const view = buildCouncilView(rows);
    const xai = view.seats.find((s) => s.key === "xai");
    expect(xai?.ok).toBe(false);
    expect(xai?.turns).toBe(0);
    expect(xai?.error).toBe("401 no key");
  });

  it("never adopts '?' as a seat's model", () => {
    // "?" is the placeholder the engine writes for a call that never
    // returned. Showing it as a model name is showing a lie.
    const view = buildCouncilView(rows);
    expect(view.seats.find((s) => s.key === "xai")?.model).toBe("");
  });

  it("reports null rather than 0 when a seat carries no timing at all", () => {
    const view = buildCouncilView([row({ speaker: "openai", content: "p", ms: null })]);
    expect(view.seats[0].totalMs).toBeNull();
    expect(view.timed).toBe(false);
    expect(view.totalMs).toBeNull();
  });

  it("sums only the turns that were measured, in a mixed session", () => {
    const view = buildCouncilView([
      row({ speaker: "openai", content: "p", round: 1, ms: null }),
      row({ speaker: "openai", content: "[round 2] d", round: 2, ms: 500 }),
    ]);
    expect(view.seats[0].totalMs).toBe(500);
    expect(view.timed).toBe(true);
  });
});

describe("parseObjections", () => {
  const text = [
    "STEELMAN: the council says ship it now because the cost is bounded.",
    "OBJECTION 1 | fatal | The cost is not bounded; the vendor bills per connected minute. | TEST: read the pricing page",
    "OBJECTION 2 | material | No rollback path is priced. | TEST: try reverting on staging",
  ].join("\n");

  it("reads verdict, claim and test", () => {
    const out = parseObjections(text);
    expect(out).toHaveLength(2);
    expect(out[0].verdict).toBe("fatal");
    expect(out[0].claim).toMatch(/^The cost is not bounded/);
    expect(out[0].test).toBe("read the pricing page");
    expect(out[0].ruling).toBeNull();
  });

  it("tolerates the markdown models wrap it in", () => {
    const out = parseObjections("- **OBJECTION 1** | material | a claim | TEST: a check");
    expect(out).toHaveLength(1);
    expect(out[0].verdict).toBe("material");
  });

  it("drops a line whose verdict is not one of the three", () => {
    // An unrecognised verdict is the model freelancing. Rendering it would
    // put a severity on the page that the rubric does not define.
    expect(parseObjections("OBJECTION 1 | serious | claim | TEST: t")).toEqual([]);
  });

  it("caps at three — a fourth line is a model ignoring its brief", () => {
    const many = [1, 2, 3, 4, 5]
      .map((n) => `OBJECTION ${n} | material | claim ${n} | TEST: t`)
      .join("\n");
    expect(parseObjections(many)).toHaveLength(3);
  });

  it("says so when no test was given rather than showing an empty cell", () => {
    // The brief says an objection with no runnable test is an opinion. It
    // still gets shown, labelled, rather than silently looking complete.
    expect(parseObjections("OBJECTION 1 | fatal | a claim")[0].test).toBe(
      "(no test given)"
    );
  });

  it("finds nothing in a CONCUR reply", () => {
    expect(parseObjections("STEELMAN: fair\nCONCUR: the case holds.")).toEqual([]);
  });
});

describe("applyRulings", () => {
  it("matches rulings to objections by their number", () => {
    const objections = parseObjections(
      "OBJECTION 1 | fatal | a | TEST: t\nOBJECTION 2 | material | b | TEST: u"
    );
    applyRulings(objections, "1 | accept | the cost model was wrong\n2 | reject | priced already\nREVISED: NOCHANGE");
    expect(objections[0].ruling).toBe("accept");
    expect(objections[0].reason).toBe("the cost model was wrong");
    expect(objections[1].ruling).toBe("reject");
  });

  it("ignores a ruling that points at an objection that does not exist", () => {
    const objections = parseObjections("OBJECTION 1 | fatal | a | TEST: t");
    applyRulings(objections, "5 | accept | nonsense");
    expect(objections[0].ruling).toBeNull();
  });

  it("leaves unruled objections null rather than defaulting them", () => {
    // Defaulting an unruled objection to "reject" would let a truncated
    // rebuttal silently dismiss a fatal objection.
    const objections = parseObjections(
      "OBJECTION 1 | fatal | a | TEST: t\nOBJECTION 2 | fatal | b | TEST: u"
    );
    applyRulings(objections, "1 | accept | yes");
    expect(objections[1].ruling).toBeNull();
  });
});

describe("parseSteelman", () => {
  it("takes the restatement and stops at the first objection", () => {
    expect(
      parseSteelman("STEELMAN: they argue X because Y.\nOBJECTION 1 | fatal | z | TEST: t")
    ).toBe("they argue X because Y.");
  });
  it("stops at CONCUR too", () => {
    expect(parseSteelman("STEELMAN: the case.\nCONCUR: it holds.")).toBe("the case.");
  });
  it("is null when there is none", () => {
    expect(parseSteelman("no steelman here")).toBeNull();
  });
});

describe("the Devil's Advocate view", () => {
  const base = [
    row({ speaker: "openai", content: "p", round: 1 }),
    row({ speaker: "atlas", role: "synthesis", content: "ship it", ms: 2000 }),
  ];

  it("reports a concur with its model and steelman", () => {
    const view = buildCouncilView([
      ...base,
      row({
        speaker: DA_SPEAKER,
        model: "grok-y",
        content: DA_PREFIX + "STEELMAN: the case.\nCONCUR: it holds.",
        ms: 3100,
      }),
    ]);
    expect(view.da.record).toBe("concur");
    expect(view.da.model).toBe("grok-y");
    expect(view.da.steelman).toBe("the case.");
    expect(view.da.objections).toEqual([]);
    expect(view.da.ms).toBe(3100);
  });

  it("numbers objections from 1 and carries their rulings", () => {
    const view = buildCouncilView([
      ...base,
      row({
        speaker: DA_SPEAKER,
        model: "grok-y",
        content:
          DA_PREFIX +
          "STEELMAN: fair.\nOBJECTION 1 | fatal | a claim | TEST: t\nOBJECTION 2 | material | b claim | TEST: u",
      }),
      row({
        speaker: "rebuttal",
        model: "claude",
        content: "[rebuttal] 1 | defer | unresolved, needs the check\n2 | reject | already priced",
        ms: 4200,
      }),
    ]);
    expect(view.da.record).toBe("objected");
    expect(view.da.objections.map((o) => o.index)).toEqual([1, 2]);
    expect(view.da.objections[0].ruling).toBe("defer");
    expect(view.da.rebuttalMs).toBe(4200);
  });

  it("carries deferred objections into openDisagreements, and ONLY those", () => {
    // The one thing that must never be compressed away. accept and reject are
    // both resolved; defer means real and unresolved.
    const view = buildCouncilView([
      ...base,
      row({
        speaker: DA_SPEAKER,
        content:
          DA_PREFIX +
          "OBJECTION 1 | fatal | deferred claim | TEST: run it\nOBJECTION 2 | material | rejected claim | TEST: u\nOBJECTION 3 | material | accepted claim | TEST: v",
      }),
      row({
        speaker: "rebuttal",
        content: "[rebuttal] 1 | defer | open\n2 | reject | no\n3 | accept | changed",
      }),
    ]);
    expect(view.openDisagreements).toEqual([
      "deferred claim (test: run it)",
    ]);
  });

  it("distinguishes a recorded skip from an absent phase", () => {
    // "we know it did not run" and "we have no idea" are different facts, and
    // the whole point of writing skips down was to stop conflating them.
    const skipped = buildCouncilView([
      ...base,
      row({ speaker: DA_SPEAKER, content: DA_SKIP_PREFIX + "solo mode", ok: false }),
    ]);
    expect(skipped.da.record).toBe("skipped");
    expect(skipped.da.skipReason).toBe("solo mode");
    // A skip row is not a ruling, so it must not be mistaken for the DA turn.
    expect(skipped.da.steelman).toBeNull();
    expect(skipped.da.model).toBeNull();

    const absent = buildCouncilView(base);
    expect(absent.da.record).toBe("absent");
    expect(absent.da.skipReason).toBeNull();
  });

  it("flags a ruling that arrived after the phase was abandoned", () => {
    const view = buildCouncilView([
      ...base,
      row({
        speaker: DA_SPEAKER,
        content: DA_LATE_PREFIX + DA_PREFIX + "STEELMAN: x.\nCONCUR: holds.",
      }),
    ]);
    expect(view.da.late).toBe(true);
    expect(view.da.record).toBe("concur");
  });
});

describe("synthesis and revision", () => {
  it("takes the LAST synthesis as the answer that stands", () => {
    const view = buildCouncilView([
      row({ speaker: "openai", content: "p", round: 1 }),
      row({ speaker: "atlas", role: "synthesis", content: "original answer" }),
      row({
        speaker: "atlas",
        role: "synthesis",
        content: "[revised under challenge] corrected answer",
      }),
    ]);
    // The revision is what actually shipped — the engine's finalContent is
    // the revision — so it is the answer, and the original is kept beside it
    // rather than replaced, because "the answer changed under challenge" is
    // the most interesting thing a session can report.
    expect(view.synthesis?.content).toBe("corrected answer");
    expect(view.original?.content).toBe("original answer");
    expect(view.revision?.content).toBe("corrected answer");
    expect(view.da.revised).toBe(true);
    expect(view.complete).toBe(true);
  });

  it("has no revision when the answer stood", () => {
    const view = buildCouncilView([
      row({ speaker: "atlas", role: "synthesis", content: "answer" }),
    ]);
    expect(view.revision).toBeNull();
    expect(view.original?.content).toBe("answer");
    expect(view.synthesis?.content).toBe("answer");
    expect(view.da.revised).toBe(false);
  });

  it("marks a session that died before synthesis as incomplete", () => {
    // A round killed mid-flight leaves advisor turns and no synthesis, and
    // nothing else distinguishes it from a finished one.
    const view = buildCouncilView([row({ speaker: "openai", content: "p", round: 1 })]);
    expect(view.complete).toBe(false);
    expect(view.synthesis).toBeNull();
  });

  it("survives an empty session without throwing", () => {
    const view = buildCouncilView([]);
    expect(view.rounds).toEqual([]);
    expect(view.seats).toEqual([]);
    expect(view.complete).toBe(false);
    expect(view.da.record).toBe("absent");
    expect(view.totalMs).toBeNull();
  });
});

describe("formatMs — the number that decides a timeout", () => {
  it("keeps sub-second in ms and seconds to one decimal", () => {
    expect(formatMs(200)).toBe("200ms");
    expect(formatMs(999)).toBe("999ms");
    expect(formatMs(1000)).toBe("1.0s");
    expect(formatMs(7700)).toBe("7.7s");
  });
  it("shows an em dash rather than inventing a zero", () => {
    expect(formatMs(null)).toBe("—");
    expect(formatMs(Number.NaN)).toBe("—");
    expect(formatMs(-5)).toBe("—");
  });
});

describe("seat naming", () => {
  it("names the vendors and ATLAS's internal seats", () => {
    expect(seatName("openai")).toBe("GPT");
    expect(seatName("mistral")).toBe("Mistral");
    expect(seatName("groq")).toBe("Groq");
    expect(seatName("perplexity")).toBe("Perplexity");
    expect(seatName(DA_SPEAKER)).toBe("Devil's Advocate");
    expect(isInternalSeat("skeptic")).toBe(true);
    expect(isInternalSeat("openai")).toBe(false);
  });
  it("falls back to the key, never to 'unknown'", () => {
    // A new provider must show up under its own name the day it is added,
    // not as an anonymous row.
    expect(seatName("newvendor")).toBe("newvendor");
  });
});
