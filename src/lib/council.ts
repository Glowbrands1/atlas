import {
  Provider,
  ChatTurn,
  ProviderReply,
  availableProviders,
  getProvider,
} from "./providers";
import { db, councilSessions, councilTurns } from "@/db";
import { withBudget } from "./resilience";
import { rosterAllows } from "./seats";
import {
  DA_SPEAKER,
  DA_PREFIX,
  DA_LATE_PREFIX,
  DA_SKIP_PREFIX,
} from "./councilrecord";
// The objection wire format is parsed in exactly one place. It used to be
// parsed here AND again by whatever rendered the session, and two parsers
// over one format drift until the page and the footer disagree about how
// many objections there were.
import {
  applyRulings,
  parseObjections,
  type DaObjectionView,
} from "./council-view";

/**
 * ATLAS's council — collaborative deliberation, recorded turn-by-turn so the
 * /learning page can replay it as a conversation.
 *
 * v0.8.10: the council is a chaired working session, not a one-shot poll.
 *
 *   Round 1    — every seat states an independent position (parallel).
 *   Chair      — ATLAS reads the table, names agreements and live tensions,
 *                sets the agenda for the next round, and rules CONTINUE or
 *                SYNTHESIZE.
 *   Round 2+   — seats speak TO each other by name: challenge, concede, and
 *                build. Capped by COUNCIL_ROUNDS (default 2 discussion
 *                rounds; 0 restores the old one-shot poll).
 *   Synthesis  — ATLAS closes in one unified voice, reflecting how the debate
 *                actually moved.
 *   DA         — a.47: one seat model attacks the finished synthesis, and
 *                ATLAS answers it. See "The Devil's Advocate phase" below.
 *
 * Two modes, chosen automatically:
 *   - council: outside providers hold the seats.
 *   - solo:    no outside keys yet → ATLAS's internal Analyst/Skeptic/Visionary
 *              seats run the same debate. Keys landing in the env upgrades it to
 *              the real council with no code change.
 *
 * Seats that error are skipped for that round, never fatal.
 */

/**
 * ── The Devil's Advocate phase (a.47) ──────────────────────────────
 *
 * WHY IT EXISTS. Claude chairs the debate, rules when it has converged, and
 * then writes the synthesis. Five outside models contribute positions and then
 * Claude decides what they meant. Until now **no non-Claude model ever saw the
 * conclusion.** The DA closes that loop: one seat model attacks the finished
 * answer, ATLAS replies, and the recommendation either stands or is revised.
 *
 * FOUR RULES IT IS BUILT AROUND, each one a failure mode it is avoiding:
 *
 *  1. It must never cost the Owner their answer. Every failure path — a down provider,
 *     an unparseable reply, a timeout — returns the ORIGINAL synthesis and says
 *    so on the artifact. A phase that did not run is stamped 'DA: not run'; one
 *    that ran but did not resolve in time is stamped 'DA: pending'. Silence is
 *    never allowed, because a challenge phase that quietly did not run reads
 *    exactly like a synthesis that survived challenge.
 *  2. It must not be Claude. Claude already holds three roles in a round. A
 *     Claude DA is a fourth pass of the same judgement. In solo mode there are
 *     no outside seats, so the phase does not run at all rather than become the
 *     internal Skeptic seat under another name.
 *
 * 3. It must not slow the answer down. The Owner's ceiling is ~15s. a.47 raced ONE
 *    wall clock (COUNCIL_DA_MS) around BOTH calls, and the rebuttal alone cost
 *    35-69s — so the objection path was structurally unreachable and the phase
 *    reached a ruling exactly zero times in three live rounds. a.48 gives each
 *    call its own budget (COUNCIL_DA_CALL_MS 7s, COUNCIL_DA_REBUTTAL_MS 8s) and
 *    strips the council transcript from the rebuttal, which is what made it
 *    expensive. 'concur' still costs ONE call, because there is nothing to rebut.
 *    If the phase still overruns the ceiling the answer ships unchanged and the
 *    footer says 'DA: pending' — never 'not run', which was a lie the record
 *    contradicted. Late turns are written tagged '[late]'.
 *
 *  4. It must not make the answer longer. A revision is only accepted if it is
 *     no more than 1.25x the original. Otherwise the original stands and the
 *     objection is logged. Verbosity is a defect in this seat specifically.
 *
 * WHAT THE OWNER SEES: the answer, as always. The DA shows up as one compact footer
 * line, plus any deferred objection carried with its test. The full transcript —
 * steelman, every objection, every verdict — lands in council_turns and replays
 * on the Learning page. The footer is the interface; the turns are the record.
 *
 * KILL SWITCH: COUNCIL_DA=0 in the Vercel env turns the phase off with no
 * deploy. Nothing else in the council changes when it is off.
 */

export interface CouncilResult {
  reply: ProviderReply;
  advisors: { provider: string; model: string; ok: boolean; error?: string }[];
  sessionId?: number;
  rounds?: number;
  /** a.47: the DA phase outcome, for the artifact and for the trial log. */
  da?: DaOutcome;
}

/** Defined by the shared reader; re-exported so call sites here read plainly. */
export type DaObjection = Omit<DaObjectionView, "index">;

export interface DaOutcome {
  /** "concur" | "objected" | "skipped" */
  status: "concur" | "objected" | "skipped";
  /** provider id that held the DA chair this round, when it ran */
  provider?: string;
  model?: string;
  /** why it did not run, when status is "skipped" */
  note?: string;
  objections: DaObjection[];
  /** true when an accepted objection actually changed the recommendation */
  revised: boolean;
}

/** Compact, storable error description for a failed seat. */
function errorDetail(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/\s+/g, " ").trim().slice(0, 300) || "unknown error";
}

/** Max chaired discussion rounds after positions. 0 = classic one-shot. */
function maxCollabRounds(): number {
  const raw = Number(process.env.COUNCIL_ROUNDS ?? "2");
  if (!Number.isFinite(raw)) return 2;
  return Math.max(0, Math.min(3, Math.floor(raw)));
}

/** a.47: DA phase on/off. Default on; COUNCIL_DA=0 disables with no deploy. */
function daEnabled(): boolean {
  const raw = (process.env.COUNCIL_DA ?? "1").trim().toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "off" || raw === "no");
}

/** a.47: hard wall clock for the whole DA phase, in ms. The Owner's ceiling is ~15s. */
function daBudgetMs(): number {
  const raw = Number(process.env.COUNCIL_DA_MS ?? "15000");
  if (!Number.isFinite(raw)) return 15_000;
  return Math.max(3_000, Math.min(60_000, Math.floor(raw)));
}

/** a.48: per-call budgets. A whole-phase ceiling is not a budget for two calls.
 *  a.49: 10s. 7s was under the slowest seat measured in s41 (mistral, 7.7s) and
 *  turned a healthy provider into "unavailable" on its first live round. */
function daCallMs(): number {
  const raw = Number(process.env.COUNCIL_DA_CALL_MS ?? "10000");
  if (!Number.isFinite(raw)) return 10_000;
  return Math.max(2_000, Math.min(30_000, Math.floor(raw)));
}

/** a.48: the rebuttal answers two objections in a paragraph. Not a synthesis. */
function daRebuttalMs(): number {
  const raw = Number(process.env.COUNCIL_DA_REBUTTAL_MS ?? "7000");
  if (!Number.isFinite(raw)) return 7_000;
  return Math.max(2_000, Math.min(30_000, Math.floor(raw)));
}

/* a.48 raced each call against its own budget with a private copy of
   withBudget. a.63 promoted it to resilience.ts, unchanged in behaviour and
   with its timer cleaned up. See there for why it is not the aborted-in-
   flight budget s44 warns about. */

const SEATS: { speaker: string; mandate: string }[] = [
  {
    speaker: "analyst",
    mandate:
      "You are the Analyst seat of ATLAS's council. Break the question down pragmatically: the facts at hand, the constraints, the concrete options with tradeoffs. No cheerleading, no doom — just the clearest possible read. Be concise (under 180 words).",
  },
  {
    speaker: "skeptic",
    mandate:
      "You are the Skeptic seat of ATLAS's council. Attack the question: what could go wrong, what's being assumed without evidence, what's the strongest case AGAINST the obvious answer, what would you check before committing. Be concise (under 180 words).",
  },
  {
    speaker: "visionary",
    mandate:
      "You are the Visionary seat of ATLAS's council. Zoom out: what does this look like if it goes very right, what bigger opportunity is hiding here, what would the ambitious version be. Ground it — no fluff. Be concise (under 180 words).",
  },
];

async function recordSession(
  question: string,
  mode: string,
  conversationId: number | null
): Promise<number | undefined> {
  try {
    const [row] = await db
      .insert(councilSessions)
      .values({ question: question.slice(0, 2000), mode, conversationId })
      .returning({ id: councilSessions.id });
    return row.id;
  } catch (err) {
    console.error("council: failed to record session", err);
    return undefined;
  }
}

/**
 * `ms` is how long the model call took and `round` is where the turn sat in
 * the session. Both are nullable and both are passed explicitly rather than
 * defaulted: a seat with no measurement is a different fact from a seat that
 * answered in 0ms, and this table is the evidence base for a scored trial.
 */
async function recordTurn(
  sessionId: number | undefined,
  turn: {
    speaker: string;
    model: string;
    role: "advisor" | "synthesis";
    content: string;
    ok: boolean;
    ms?: number | null;
    round?: number | null;
  }
) {
  if (!sessionId) return;
  try {
    await db.insert(councilTurns).values({ sessionId, ...turn });
  } catch (err) {
    console.error("council: failed to record turn", err);
  }
}

/** A seat at the table, mode-agnostic. */
interface Seat {
  key: string;
  invoke: (
    system: string,
    turns: ChatTurn[],
    maxTokens: number
  ) => Promise<ProviderReply>;
}

interface Spoken {
  speaker: string;
  content: string;
  round: number;
}

function transcript(spoken: Spoken[]): string {
  return spoken
    .map(
      (s) =>
        "### " + s.speaker + " (round " + s.round + ")" + "\n" + s.content
    )
    .join("\n\n");
}

const POSITION_NOTE =
  "── COUNCIL: ROUND 1 (positions) ──\n" +
  "You are one seat on a multi-AI council convened and chaired by ATLAS. Give your independent position on the question: concrete, terse, opinionated. Your fellow seats will read and challenge it in the next round, so commit to specifics rather than hedging.";

function collabNote(key: string, round: number, spoken: Spoken[]): string {
  return (
    "── COUNCIL: ROUND " + round + " (discussion) ──\n" +
    "You are the seat '" + key + "' on a multi-AI council chaired by ATLAS. The transcript so far is below — your earlier contribution is in it.\n" +
    "This round is a working discussion, not a re-poll. Respond directly TO your fellow seats: name them, say where they changed your mind, concede points you have lost, challenge weak claims, and BUILD — combine the strongest pieces on the table into something better than any single position. Follow the chair's agenda. Do not repeat your earlier answer. Under 250 words.\n\n" +
    "COUNCIL TRANSCRIPT SO FAR:\n\n" +
    transcript(spoken)
  );
}

function chairBrief(spoken: Spoken[]): string {
  return (
    "── COUNCIL: CHAIR'S NOTE ──\n" +
    "You are ATLAS, chairing this council session. The transcript so far is below.\n" +
    "Write a short chair's note TO the council (not to the Owner): 2–6 sentences. Name the real agreements, the live disagreements, and the specific points the seats should resolve or build on next round. Be a demanding chair — push toward the best combined answer, not consensus for its own sake.\n" +
    "End with exactly one line: 'VERDICT: CONTINUE' if another round of discussion would materially improve the answer, or 'VERDICT: SYNTHESIZE' if the debate has converged and you are ready to close it yourself.\n\n" +
    "COUNCIL TRANSCRIPT SO FAR:\n\n" +
    transcript(spoken)
  );
}

// ── Devil's Advocate: prompts ──────────────────────────────────────

function daBrief(question: string, synthesis: string): string {
  return (
    "── COUNCIL: DEVIL'S ADVOCATE ──\n" +
    "A multi-AI council chaired by ATLAS has just closed its session and produced the recommendation below. You are the Devil's Advocate. You did not write it and you are not defending it.\n" +
    "You OBJECT — you never write a recommendation of your own, and you never get the last word. ATLAS answers you after this.\n\n" +
    "Answer in EXACTLY this format and nothing else:\n\n" +
    "STEELMAN: <restate the council's case at its strongest, in your own words, under 120 words. If you cannot state it fairly, you have not understood it and your objections do not count.>\n" +
    "OBJECTION 1 | <fatal|material|alternative> | <the specific claim you are attacking, one sentence> | TEST: <the cheapest concrete check that would settle it>\n" +
    "OBJECTION 2 | ... (optional)\n" +
    "OBJECTION 3 | ... (optional)\n\n" +
    "Or, if the recommendation genuinely survives scrutiny, answer with the STEELMAN line and then exactly:\n" +
    "CONCUR: <one sentence on why the case holds>\n\n" +
    "Rules. At most three objections, ranked most serious first. 'fatal' = fails on its own terms or contradicts a fact already in evidence. 'material' = survives but carries an unpriced cost, risk or dependency. 'alternative' = a route the council did not consider that may dominate. An objection with no runnable test is an opinion — do not raise it. CONCUR is a real answer and is not a failure; manufactured dissent is worse than none. Be terse: verbosity is a defect in this seat.\n\n" +
    "THE QUESTION THE OWNER ASKED:\n" + question + "\n\n" +
    "THE COUNCIL'S RECOMMENDATION:\n" + synthesis
  );
}

function rebuttalBrief(
  question: string,
  synthesis: string,
  objections: DaObjection[]
): string {
  const list = objections
    .map(
      (o, i) =>
        (i + 1) + ". [" + o.verdict + "] " + o.claim + "\n   TEST: " + o.test
    )
    .join("\n");
  return (
    "── COUNCIL: REBUTTAL ──\n" +
    "You are ATLAS. You chaired this council and wrote the recommendation below. A Devil's Advocate running on a different vendor's model has attacked it. You get exactly one reply per objection, then the recommendation stands or is revised. Be honest, not defensive — the point of the phase is to catch what you missed, and conceding a good objection is the phase working.\n\n" +
    "Answer in EXACTLY this format and nothing else:\n\n" +
    "1 | <accept|reject|defer> | <one sentence: what changed, why it fails, or why it is unresolved>\n" +
    "2 | ... (one line per objection, in order)\n" +
    "REVISED: NOCHANGE\n" +
    "  ...or, if you accepted an objection that changes what the Owner should actually do:\n" +
    "REVISED:\n" +
    "<the corrected recommendation in full, in your own voice, SAME LENGTH OR SHORTER than the original. Mark what changed inline in parentheses, e.g. '(revised: the cost estimate assumed X)'. Do not add a section about the debate.>\n\n" +
    "Rules. 'accept' means you were wrong and the answer changes — say what changed. 'reject' means the objection fails, and you say why. 'defer' means it is real and unresolved; it will be carried to the Owner with its test attached, so use it honestly rather than as a soft reject. Only write a REVISED block when an 'accept' genuinely changes the recommendation; a wording tweak is NOCHANGE. Never make the answer longer.\n\n" +
    "THE QUESTION THE OWNER ASKED:\n" + question + "\n\n" +
    "YOUR RECOMMENDATION:\n" + synthesis + "\n\n" +
    "THE OBJECTIONS:\n" + list
  );
}

// ── Devil's Advocate: parsing ──────────────────────────────────────
// parseObjections and applyRulings now live in ./council-view, because the
// page that replays a session has to read the same format and had begun
// growing its own copy.

/**
 * Pull the revised recommendation out of the rebuttal, if there is one.
 * Returns null for NOCHANGE, for a missing block, or for anything that would
 * make the answer materially longer — the original always wins by default.
 */
function parseRevision(text: string, original: string): string | null {
  const m = text.match(/^\s*REVISED:\s*([\s\S]*)$/im);
  if (!m) return null;
  const body = m[1].trim();
  if (!body || /^NOCHANGE\b/i.test(body)) return null;
  if (body.length < 40) return null; // a stub, not an answer
  if (body.length > original.length * 1.25) {
    console.warn(
      "[council/da] revision rejected: " +
        body.length +
        " chars vs original " +
        original.length
    );
    return null;
  }
  return body;
}

/** One compact line, appended to the answer. The record lives in council_turns. */
function footer(
  seatsOk: number,
  seatsTotal: number,
  rounds: number,
  da: DaOutcome | undefined
): string {
  const bits = [
    "council · " + seatsOk + "/" + seatsTotal + " seats · " + rounds + " round" + (rounds === 1 ? "" : "s"),
  ];
  if (!da) bits.push("DA: not run");
  else if (da.status === "skipped" && (da.note ?? "").startsWith("timeout"))
    bits.push("DA: pending — ruling lands on the Learning page");
  else if (da.status === "skipped") bits.push("DA: not run — " + (da.note ?? "unavailable"));
  else if (da.status === "concur") bits.push("DA " + (da.model ?? da.provider) + ": concur");
  else {
    const counts = da.objections.length;
    bits.push(
      "DA " +
        (da.model ?? da.provider) +
        ": " +
        counts +
        " objection" +
        (counts === 1 ? "" : "s") +
        (da.revised ? ", answer revised" : ", answer stands")
    );
  }
  return "\n\n—\n*" + bits.join(" · ") + "*";
}

/** Deferred objections are the one thing that must never be compressed away. */
function deferredBlock(da: DaOutcome | undefined): string {
  if (!da) return "";
  const open = da.objections.filter((o) => o.ruling === "defer");
  if (!open.length) return "";
  return (
    "\n\n**Unresolved:** " +
    open
      .slice(0, 2)
      .map((o) => o.claim + " (test: " + o.test + ")")
      .join(" · ")
  );
}

// ── The DA phase itself ────────────────────────────────────────────

/**
 * Runs the challenge and the rebuttal. NEVER throws, never returns a worse
 * answer than it was given: on any failure it reports `skipped` and the caller
 * keeps the original synthesis.
 */
async function runDaPhase(opts: {
  primary: Provider;
  seats: Seat[];
  seatKeysThatAnswered: string[];
  mode: string;
  question: string;
  synthesis: string;
  system: string;
  turns: ChatTurn[];
  sessionId: number | undefined;
  /** a.48: flipped by the outer race. Turns written after this are late. */
  abandoned: { v: boolean };
}): Promise<{ outcome: DaOutcome; revision: string | null }> {
  const { primary, seats, seatKeysThatAnswered, mode, question, synthesis } = opts;
  const skip = (note: string): { outcome: DaOutcome; revision: null } => ({
    outcome: { status: "skipped", note, objections: [], revised: false },
    revision: null,
  });

  if (!daEnabled()) return skip("disabled");
  // Rule 2: never Claude arguing with itself. In solo mode every seat IS the
  // primary, so the phase does not run rather than become the Skeptic seat
  // wearing a different hat.
  if (mode !== "council") return skip("solo mode — no outside seat to hold it");

  // Rotate the chair across seats so no single vendor becomes "the critic",
  // and never give it to the model that wrote the synthesis. Keyed on the
  // session id so the rotation is deterministic and auditable after the fact.
  const eligible = seats.filter(
    (s) => s.key !== primary.id && seatKeysThatAnswered.includes(s.key)
  );
  if (!eligible.length) return skip("no seat available");
  const pick = eligible[(opts.sessionId ?? 0) % eligible.length];

  let daReply: ProviderReply;
  const daAt = Date.now();
  try {
    daReply = await withBudget(
      pick.invoke(opts.system + "\n\n" + daBrief(question, synthesis), opts.turns, 600),
      daCallMs(),
      "da call"
    );
  } catch (err) {
    console.error("council/da: " + pick.key + " failed", err);
    // a.49: say WHY. "unavailable" cannot be told apart from "budget too tight",
    // which is exactly the mistake a.48 made and could not diagnose from its own
    // footer: 7s was under mistral's measured 7.7s and read as a dead provider.
    return skip(pick.key + " unavailable — " + errorDetail(err));
  }
  const daText = (daReply.content ?? "").trim();
  if (!daText) return skip(pick.key + " returned nothing");

  await recordTurn(opts.sessionId, {
    speaker: DA_SPEAKER,
    model: daReply.model,
    role: "advisor",
    content: (opts.abandoned.v ? DA_LATE_PREFIX : "") + DA_PREFIX + daText,
    ok: true,
    // The measurement that a 7s budget once got wrong: this app set a
    // per-call ceiling under its slowest healthy provider (mistral at 7.7s)
    // and read the timeout as a dead vendor. Recording it makes the next
    // budget an observation instead of a guess.
    ms: Date.now() - daAt,
  });

  const objections = parseObjections(daText);
  const needsAnswer = objections.filter(
    (o) => o.verdict === "fatal" || o.verdict === "material"
  );

  // Rule 3: `concur` costs one call, not two. There is nothing to rebut.
  if (!objections.length || !needsAnswer.length) {
    return {
      outcome: {
        status: objections.length ? "objected" : "concur",
        provider: pick.key,
        model: daReply.model,
        objections,
        revised: false,
      },
      revision: null,
    };
  }

  let rebuttal: ProviderReply;
  const rebuttalAt = Date.now();
  try {
    // a.48: the rebuttal does NOT need the council transcript. rebuttalBrief
    // already carries the question, the synthesis and the objections; passing
    // opts.turns is what made this call cost 35-69s. It answers two objections
    // in a paragraph — 450 tokens, no transcript, its own budget.
    rebuttal = await withBudget(
      primary.chat(
        opts.system + "\n\n" + rebuttalBrief(question, synthesis, objections),
        [],
        { maxTokens: 450 }
      ),
      daRebuttalMs(),
      "rebuttal"
    );
  } catch (err) {
    console.error("council/da: rebuttal failed", err);
    // The challenge happened and is on the record; the answer stands unrebutted.
    return {
      outcome: {
        status: "objected",
        provider: pick.key,
        model: daReply.model,
        objections,
        revised: false,
        note: "rebuttal unavailable",
      },
      revision: null,
    };
  }

  const rebuttalText = (rebuttal.content ?? "").trim();
  await recordTurn(opts.sessionId, {
    speaker: "rebuttal",
    model: rebuttal.model,
    role: "advisor",
    content: (opts.abandoned.v ? "[late] " : "") + "[rebuttal] " + rebuttalText,
    ok: true,
    ms: Date.now() - rebuttalAt,
  });

  applyRulings(objections, rebuttalText);
  const revision = parseRevision(rebuttalText, synthesis);
  const accepted = objections.some((o) => o.ruling === "accept");

  return {
    outcome: {
      status: "objected",
      provider: pick.key,
      model: daReply.model,
      objections,
      revised: Boolean(revision) && accepted,
    },
    revision: accepted ? revision : null,
  };
}

export async function councilRespond(
  primary: Provider,
  system: string,
  turns: ChatTurn[],
  conversationId: number | null = null,
  /** a.100: cap the chaired rounds below COUNCIL_ROUNDS for callers on a
   *  clock. 0 = classic one-shot poll (positions → synthesis → DA), which
   *  is what the Watch digest runs inside reflect's budget - session 37
   *  proved the full ceremony spends its 150 s on discussion and never
   *  reaches a synthesis. Chat traffic passes nothing and is unchanged.
   *  a.101: synthMaxTokens - session 38's synthesis was cut at the default
   *  2,048 mid-pick-5 and the digest shipped four picks; a structured
   *  answer needs the room its schema implies. */
  opts: { maxRounds?: number; synthMaxTokens?: number } = {}
): Promise<CouncilResult> {
  const question = turns[turns.length - 1]?.content ?? "";
  // a.114: every brain with a key sits, unless COUNCIL_SEATS names who does.
  // Ten brains is a long table; the roster lets the Owner pick the voices they
  // wants without pulling anyone's key.
  const outside = availableProviders().filter(
    (p) => p.id !== primary.id && rosterAllows(p.id, process.env.COUNCIL_SEATS)
  );
  const mode = outside.length > 0 ? "council" : "solo";
  const sessionId = await recordSession(question, mode, conversationId);

  const seats: Seat[] =
    mode === "council"
      ? outside.map((a) => ({
          key: a.id,
          invoke: (sys, t, mt) => a.chat(sys, t, { maxTokens: mt }),
        }))
      : SEATS.map((seat) => ({
          key: seat.speaker,
          invoke: (sys, t, mt) =>
            primary.chat(seat.mandate + "\n\nContext about the Owner:\n" + sys, t, {
              maxTokens: mt,
            }),
        }));

  // ── Round 1: independent positions ───────────────────────────────
  const first = await Promise.all(
    seats.map(async (s) => {
      // Measured per seat, not around Promise.all: the seats run in parallel,
      // so a wall clock on the group only ever reports the slowest one and
      // tells you nothing about which that was.
      const t0 = Date.now();
      try {
        const r = await s.invoke(system + "\n\n" + POSITION_NOTE, turns, 1024);
        return {
          key: s.key,
          ok: true,
          model: r.model,
          content: r.content,
          error: undefined as string | undefined,
          ms: Date.now() - t0,
        };
      } catch (err) {
        console.error("council: seat " + s.key + " failed in round 1", err);
        return {
          key: s.key,
          ok: false,
          model: "?",
          content: "",
          error: errorDetail(err),
          // A failure took time too, and how long it took is how you tell a
          // refused key from a timeout.
          ms: Date.now() - t0,
        };
      }
    })
  );
  for (const c of first)
    await recordTurn(sessionId, {
      speaker: c.key,
      model: c.model,
      role: "advisor",
      content: c.content || (c.error ? "seat error: " + c.error : "(no answer)"),
      ok: c.ok,
      ms: c.ms,
      round: 1,
    });

  const advisors = first.map((c) => ({
    provider: c.key,
    model: c.model,
    ok: c.ok,
    error: c.error,
  }));
  const spoken: Spoken[] = first
    .filter((c) => c.ok && c.content.trim())
    .map((c) => ({ speaker: c.key, content: c.content, round: 1 }));

  // Nobody answered → ATLAS answers alone, same as before.
  if (spoken.length === 0) {
    const t0 = Date.now();
    const reply = await primary.chat(system, turns);
    await recordTurn(sessionId, {
      speaker: "atlas",
      model: reply.model,
      role: "synthesis",
      content: reply.content,
      ok: true,
      ms: Date.now() - t0,
    });
    return { reply, advisors, sessionId, rounds: 0 };
  }

  // ── Chaired discussion rounds ────────────────────────────────────
  const cap = Math.min(maxCollabRounds(), opts.maxRounds ?? Infinity);
  const activeSeats = () =>
    new Set(
      spoken.filter((s) => s.speaker !== "chair").map((s) => s.speaker)
    ).size;
  let rounds = 0;

  while (rounds < cap && activeSeats() >= 2) {
    // Chair reads the table, sets the agenda, rules on continuing.
    let verdict = "CONTINUE";
    const chairAt = Date.now();
    try {
      const chair = await primary.chat(
        system + "\n\n" + chairBrief(spoken),
        turns,
        { maxTokens: 500 }
      );
      const m = chair.content.match(/VERDICT:\s*(CONTINUE|SYNTHESIZE)/i);
      if (m) verdict = m[1].toUpperCase();
      const note = chair.content
        .replace(/VERDICT:\s*(CONTINUE|SYNTHESIZE)\.?/gi, "")
        .trim();
      if (note) {
        await recordTurn(sessionId, {
          speaker: "chair",
          model: chair.model,
          role: "advisor",
          content: "[chair, after round " + (rounds + 1) + "] " + note,
          ok: true,
          ms: Date.now() - chairAt,
          round: rounds + 1,
        });
        spoken.push({ speaker: "chair", content: note, round: rounds + 1 });
      }
    } catch (err) {
      console.error("council: chair failed", err);
      break;
    }
    if (verdict === "SYNTHESIZE") break;

    const roundNo = rounds + 2; // round 1 was positions
    const replies = await Promise.all(
      seats.map(async (s) => {
        const t0 = Date.now();
        try {
          const r = await s.invoke(
            system + "\n\n" + collabNote(s.key, roundNo, spoken),
            turns,
            800
          );
          return {
            key: s.key,
            ok: true,
            model: r.model,
            content: r.content,
            ms: Date.now() - t0,
          };
        } catch (err) {
          console.error(
            "council: seat " + s.key + " failed in round " + roundNo,
            err
          );
          return { key: s.key, ok: false, model: "?", content: "", ms: Date.now() - t0 };
        }
      })
    );
    let any = false;
    for (const c of replies) {
      if (!(c.ok && c.content.trim())) continue;
      any = true;
      await recordTurn(sessionId, {
        speaker: c.key,
        model: c.model,
        role: "advisor",
        content: "[round " + roundNo + "] " + c.content,
        ok: true,
        ms: c.ms,
        round: roundNo,
      });
      spoken.push({ speaker: c.key, content: c.content, round: roundNo });
    }
    rounds++;
    if (!any) break;
  }

  // ── Synthesis: ATLAS closes the session ────────────────────────────
  const synthesisSystem = [
    system,
    "",
    "── COUNCIL MODE ──",
    "You are ATLAS and you just chaired a council session on this exact question" +
      (mode === "solo"
        ? " between your own internal seats (Analyst, Skeptic, Visionary)"
        : " between outside AI advisors") +
      ". The full transcript is below: independent positions" +
      (rounds > 0
        ? ", then " +
          rounds +
          " chaired discussion round(s) where the seats challenged and built on each other"
        : "") +
      ".",
    "Close the session for the Owner: one unified ATLAS voice with a clear recommendation. Where the discussion genuinely changed or sharpened the answer, reflect that. Do not quote seats at length.",
    // a.47: the chair already names the live disagreements every round and they
    // are all on the record — but nothing forced them into the closing answer,
    // so the one thing the Owner most needed to see was the first thing compacted
    // away. This costs no extra call.
    "If your own chair's notes named a disagreement that no later round actually resolved, carry it to the Owner in one short line rather than letting it disappear into the consensus. If everything was resolved, say nothing about it.",
    "",
    "COUNCIL TRANSCRIPT:",
    "",
    transcript(spoken),
  ].join("\n");

  const synthAt = Date.now();
  const reply = await primary.chat(
    synthesisSystem,
    turns,
    opts.synthMaxTokens ? { maxTokens: opts.synthMaxTokens } : undefined
  );
  await recordTurn(sessionId, {
    speaker: "atlas",
    model: reply.model,
    role: "synthesis",
    content: reply.content,
    ok: true,
    ms: Date.now() - synthAt,
  });

  // ── a.47: the Devil's Advocate phase ─────────────────────────────
  // Everything below is best-effort by construction. The synthesis above is
  // already written and already recorded; nothing here can take it away.
  let da: DaOutcome | undefined;
  let finalContent = reply.content;
  try {
    const budget = daBudgetMs();
    // a.48: the phase keeps running after we stop waiting for it. This flag is
    // how anything written afterwards gets marked as arriving late, so the
    // record and the footer can never say opposite things again.
    const abandoned = { v: false };
    const timeout = new Promise<{ outcome: DaOutcome; revision: null }>((resolve) =>
      setTimeout(
        () => {
          abandoned.v = true;
          resolve({
            outcome: {
              status: "skipped",
              note: "timeout at " + Math.round(budget / 1000) + "s",
              objections: [],
              revised: false,
            },
            revision: null,
          });
        },
        budget
      )
    );
    const phase = runDaPhase({
      abandoned,
      primary,
      seats,
      seatKeysThatAnswered: first.filter((c) => c.ok).map((c) => c.key),
      mode,
      question,
      synthesis: reply.content,
      system,
      turns,
      sessionId,
    });
    const { outcome, revision } = await Promise.race([phase, timeout]);
    da = outcome;
    if (revision) {
      finalContent = revision;
      await recordTurn(sessionId, {
        speaker: "atlas",
        model: reply.model,
        role: "synthesis",
        content: "[revised under challenge] " + revision,
        ok: true,
      });
    }
  } catch (err) {
    // A bug in the challenge phase must never cost the Owner their answer.
    console.error("council/da: phase failed", err);
    da = {
      status: "skipped",
      note: "error",
      objections: [],
      revised: false,
    };
  }

  // a.64 (E9): write the non-ruling down. Seven paths inside the phase and
  // two out here end in "skipped", and until now every one of them left NO
  // devils-advocate row - so a round the DA never spoke in was, in the
  // record, identical to a round where the phase does not exist. The trial
  // is scored on rulings delivered; a denominator that quietly drops its
  // misses is not a rate. Recorded once, here, where every path has landed.
  if (da && da.status === "skipped")
    await recordTurn(sessionId, {
      speaker: DA_SPEAKER,
      model: "",
      role: "advisor",
      content: DA_SKIP_PREFIX + (da.note ?? "no reason given"),
      ok: false,
    });

  const seatsOk = first.filter((c) => c.ok).length;
  const stamped: ProviderReply = {
    ...reply,
    content:
      finalContent +
      deferredBlock(da) +
      footer(seatsOk, first.length, rounds, da),
  };

  return { reply: stamped, advisors, sessionId, rounds, da };
}

/** Standalone deliberation (Learning page composer, consult_council tool,
 *  the Watch digest). */
export async function deliberate(
  question: string,
  system: string,
  opts: { maxRounds?: number; synthMaxTokens?: number } = {}
): Promise<CouncilResult> {
  const primary = getProvider();
  return councilRespond(primary, system, [{ role: "user", content: question }], null, opts);
}
