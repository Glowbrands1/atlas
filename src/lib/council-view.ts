/**
 * What a council session ACTUALLY WAS, reconstructed from its turns.
 *
 * The engine records a flat list of rows. The structure it recorded them in —
 * round 1 positions, a chair's ruling, discussion rounds where seats answer
 * each other by name, a synthesis, a Devil's Advocate attacking that
 * synthesis, and ATLAS's rebuttal — exists only as text prefixes on those rows
 * ("[round 3] ", "[chair, after round 1] ", "[da] "). Anything that wants to
 * SHOW the session has to reverse that, and every consumer doing it
 * separately is how two screens end up disagreeing about what happened.
 *
 * So it happens once, here, in a pure function with no database and no React.
 *
 * TWO THINGS THIS IS BUILT AROUND.
 *
 * 1. DISAGREEMENT IS THE PRODUCT. A council that gets averaged into a
 *    consensus paragraph is a slower, more expensive single model. The chair
 *    names live tensions every round and the Devil's Advocate raises
 *    objections with rulings on them — those are the highest-value rows in
 *    the table and the easiest to compact away. They are extracted as
 *    first-class structures, not left inside prose.
 *
 * 2. A SLOW SEAT IS A FACT, NOT A SPINNER. Turns carry `ms` now. A seat that
 *    took 7.7s and one that took 700ms should not look the same, because the
 *    difference is exactly what a timeout budget has to be set against — this
 *    app once set a 7s budget and misread its slowest healthy provider as
 *    unavailable.
 *
 * PREFIXES ARE A FALLBACK, NOT THE SOURCE. Rows written after the timing
 * migration carry a real `round` column. Older rows carry only the text
 * prefix. The reader prefers the column, falls back to the prefix, and either
 * way strips the prefix out of what gets displayed — nobody should be reading
 * "[round 3] " on a page.
 */

import {
  DA_LATE_PREFIX,
  DA_PREFIX,
  DA_SKIP_PREFIX,
  DA_SPEAKER,
  type DaRecord,
  classifyDa,
  daSkipReason,
  daWasLate,
  isComplete,
} from "./councilrecord";

export const REBUTTAL_SPEAKER = "rebuttal";
export const REBUTTAL_PREFIX = "[rebuttal] ";
export const CHAIR_SPEAKER = "chair";
export const REVISION_PREFIX = "[revised under challenge] ";

/** The row shape this reader needs. A superset of it is fine. */
export interface TurnRow {
  id: number;
  speaker: string;
  model: string;
  role: string;
  content: string;
  ok: boolean;
  ms?: number | null;
  round?: number | null;
  createdAt?: string | Date | null;
}

export type TurnKind =
  | "position"
  | "discussion"
  | "chair"
  | "synthesis"
  | "revision"
  | "devils-advocate"
  | "rebuttal"
  | "error";

export interface CouncilTurn {
  id: number;
  kind: TurnKind;
  speaker: string;
  model: string;
  /** Prefixes removed. What a person should actually read. */
  content: string;
  ok: boolean;
  ms: number | null;
  round: number | null;
  /** Arrived after the phase had already been abandoned. */
  late: boolean;
}

export interface CouncilRound {
  /** 1 = independent positions, 2+ = chaired discussion. */
  number: number;
  turns: CouncilTurn[];
  /** The chair's note that CLOSED this round, when there is one. */
  chair: CouncilTurn | null;
}

export interface DaObjectionView {
  index: number;
  verdict: "fatal" | "material" | "alternative";
  claim: string;
  test: string;
  ruling: "accept" | "reject" | "defer" | null;
  reason: string | null;
}

export interface DaView {
  record: DaRecord;
  /** Why it did not rule, when it did not. */
  skipReason: string | null;
  late: boolean;
  provider: string | null;
  model: string | null;
  steelman: string | null;
  objections: DaObjectionView[];
  /** True when the answer on the page is the revised one. */
  revised: boolean;
  ms: number | null;
  rebuttalMs: number | null;
}

export interface SeatSummary {
  key: string;
  model: string;
  /** Turns this seat actually contributed (errors excluded). */
  turns: number;
  /** Sum of the turns that carry timing. Null when NONE of them do. */
  totalMs: number | null;
  /** The slowest single call this seat made, for the same reason. */
  slowestMs: number | null;
  ok: boolean;
  error: string | null;
}

export interface CouncilView {
  complete: boolean;
  rounds: CouncilRound[];
  synthesis: CouncilTurn | null;
  /** Present only when the Devil's Advocate actually changed the answer. */
  revision: CouncilTurn | null;
  /**
   * The synthesis as first written. Equal to `synthesis` unless a revision
   * replaced it — in which case both are kept, because "the answer changed
   * under challenge" is the single most interesting thing a council session
   * can report and it is invisible if only the winner survives.
   */
  original: CouncilTurn | null;
  da: DaView;
  seats: SeatSummary[];
  /** Every unresolved thing, in one list. The point of the whole exercise. */
  openDisagreements: string[];
  /** Wall-clock sum of everything that carried a measurement. */
  totalMs: number | null;
  /** True when at least one row carries timing at all. */
  timed: boolean;
}

// ── Objection parsing ────────────────────────────────────────────────

const VERDICTS = new Set(["fatal", "material", "alternative"]);

/**
 * Pull the objections out of the Devil's Advocate's reply.
 *
 * Shared with the engine deliberately: src/lib/council.ts parses the same
 * text to decide whether a rebuttal is even needed, and two parsers over one
 * wire format drift until the page and the footer disagree about how many
 * objections there were. Tolerant of stray markdown, because the models wrap
 * the format in bullets and bold about a third of the time.
 */
export function parseObjections(text: string): Omit<DaObjectionView, "index">[] {
  const out: Omit<DaObjectionView, "index">[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/^[\s>*_#-]+/, "").trim();
    if (!/^OBJECTION\b/i.test(line)) continue;
    const parts = line.split("|").map((p) => p.trim());
    if (parts.length < 3) continue;
    const verdict = parts[1].toLowerCase().replace(/[^a-z]/g, "");
    if (!VERDICTS.has(verdict)) continue;
    const claim = parts[2].replace(/\s+/g, " ").trim();
    if (!claim) continue;
    const testPart = parts.slice(3).join(" | ");
    const test = testPart.replace(/^\s*TEST:\s*/i, "").replace(/\s+/g, " ").trim();
    out.push({
      verdict: verdict as DaObjectionView["verdict"],
      claim: claim.slice(0, 400),
      test: (test || "(no test given)").slice(0, 400),
      ruling: null,
      reason: null,
    });
    // Three is the cap the brief imposes on the model. A fourth line is the
    // model ignoring its instructions, not a fourth objection worth showing.
    if (out.length === 3) break;
  }
  return out;
}

/** Apply the rebuttal's rulings to the objections, in order. */
export function applyRulings(
  objections: Omit<DaObjectionView, "index">[],
  text: string
): void {
  for (const raw of text.split("\n")) {
    const line = raw.replace(/^[\s>*_#-]+/, "").trim();
    const m = line.match(/^(\d+)\s*\|\s*(accept|reject|defer)\b\s*\|?\s*(.*)$/i);
    if (!m) continue;
    const idx = Number(m[1]) - 1;
    if (!(idx >= 0 && idx < objections.length)) continue;
    objections[idx].ruling = m[2].toLowerCase() as DaObjectionView["ruling"];
    objections[idx].reason = m[3].replace(/\s+/g, " ").trim().slice(0, 400) || null;
  }
}

/** The DA's restatement of the case it is attacking. */
export function parseSteelman(text: string): string | null {
  const m = text.match(/^\s*STEELMAN:\s*([\s\S]*?)(?=\n\s*(?:OBJECTION|CONCUR)\b|$)/im);
  const body = m?.[1]?.replace(/\s+/g, " ").trim();
  return body ? body : null;
}

// ── Prefix handling ──────────────────────────────────────────────────

const ROUND_RE = /^\[round\s+(\d+)\]\s*/i;
const CHAIR_RE = /^\[chair,\s*after round\s+(\d+)\]\s*/i;

/**
 * Strip every recording prefix and report what it said.
 *
 * The prefixes are an artefact of how the row was written. Displaying them
 * leaks the storage format onto the page, and a reader who sees "[round 3]"
 * learns nothing they cannot see from the heading above it.
 */
export function stripPrefixes(content: string): {
  text: string;
  round: number | null;
  late: boolean;
} {
  let text = content;
  let late = false;
  let round: number | null = null;

  // "[late] " always comes first when present.
  if (text.startsWith(DA_LATE_PREFIX)) {
    late = true;
    text = text.slice(DA_LATE_PREFIX.length);
  }
  for (const p of [DA_PREFIX, DA_SKIP_PREFIX, REBUTTAL_PREFIX, REVISION_PREFIX]) {
    if (text.startsWith(p)) {
      text = text.slice(p.length);
      break;
    }
  }
  const chair = CHAIR_RE.exec(text);
  if (chair) {
    round = Number(chair[1]);
    text = text.slice(chair[0].length);
  } else {
    const r = ROUND_RE.exec(text);
    if (r) {
      round = Number(r[1]);
      text = text.slice(r[0].length);
    }
  }
  return { text: text.trim(), round, late };
}

function kindOf(row: TurnRow, text: string): TurnKind {
  if (row.speaker === DA_SPEAKER) return "devils-advocate";
  if (row.speaker === REBUTTAL_SPEAKER) return "rebuttal";
  if (row.speaker === CHAIR_SPEAKER) return "chair";
  if (row.role === "synthesis")
    return row.content.startsWith(REVISION_PREFIX) ? "revision" : "synthesis";
  if (!row.ok) return "error";
  // A seat's round-1 position carries no prefix; anything with a round above
  // 1 is discussion. Falls back to the text when the column is absent.
  const round = row.round ?? stripPrefixes(row.content).round ?? 1;
  void text;
  return round > 1 ? "discussion" : "position";
}

function toTurn(row: TurnRow): CouncilTurn {
  const { text, round: fromText, late } = stripPrefixes(row.content);
  return {
    id: row.id,
    kind: kindOf(row, text),
    speaker: row.speaker,
    model: row.model ?? "",
    content: text,
    ok: row.ok,
    // The column wins; the prefix is the fallback for rows written before it
    // existed. A parse is not a fact.
    ms: typeof row.ms === "number" && Number.isFinite(row.ms) ? row.ms : null,
    round: row.round ?? fromText,
    late,
  };
}

// ── The reader ───────────────────────────────────────────────────────

export function buildCouncilView(rows: readonly TurnRow[]): CouncilView {
  const turns = rows.map(toTurn);

  const synthesisTurns = turns.filter((t) => t.kind === "synthesis");
  const revision = turns.find((t) => t.kind === "revision") ?? null;
  const daTurn =
    turns.find((t) => t.kind === "devils-advocate" && !rowIsSkip(rows, t.id)) ?? null;
  const rebuttal = turns.find((t) => t.kind === "rebuttal") ?? null;

  // ── Rounds ──
  const byRound = new Map<number, CouncilTurn[]>();
  const chairs = new Map<number, CouncilTurn>();
  for (const t of turns) {
    if (t.kind === "chair") {
      // A chair note is stamped with the round it CLOSED.
      if (t.round !== null) chairs.set(t.round, t);
      continue;
    }
    if (t.kind !== "position" && t.kind !== "discussion" && t.kind !== "error") continue;
    const n = t.round ?? 1;
    const list = byRound.get(n) ?? [];
    list.push(t);
    byRound.set(n, list);
  }
  const rounds: CouncilRound[] = [...byRound.keys()]
    .sort((a, b) => a - b)
    .map((number) => ({
      number,
      turns: byRound.get(number) ?? [],
      chair: chairs.get(number) ?? null,
    }));

  // ── Seats ──
  const seatMap = new Map<string, SeatSummary>();
  for (const t of turns) {
    if (t.kind !== "position" && t.kind !== "discussion" && t.kind !== "error") continue;
    const seat = seatMap.get(t.speaker) ?? {
      key: t.speaker,
      model: "",
      turns: 0,
      totalMs: null,
      slowestMs: null,
      ok: false,
      error: null,
    };
    if (t.ok) {
      seat.turns += 1;
      seat.ok = true;
      if (t.model && t.model !== "?") seat.model = t.model;
      if (t.ms !== null) {
        seat.totalMs = (seat.totalMs ?? 0) + t.ms;
        seat.slowestMs = Math.max(seat.slowestMs ?? 0, t.ms);
      }
    } else if (!seat.error) {
      seat.error = t.content.replace(/^seat error:\s*/i, "").trim() || "failed";
    }
    seatMap.set(t.speaker, seat);
  }
  const seats = [...seatMap.values()].sort(
    (a, b) => (b.totalMs ?? -1) - (a.totalMs ?? -1) || a.key.localeCompare(b.key)
  );

  // ── Devil's Advocate ──
  const objections: DaObjectionView[] = daTurn
    ? parseObjections(daTurn.content).map((o, i) => ({ ...o, index: i + 1 }))
    : [];
  if (rebuttal && objections.length) applyRulings(objections, rebuttal.content);

  const da: DaView = {
    record: classifyDa(rows.map((r) => ({ ...r, content: r.content }))),
    skipReason: daSkipReason(rows.map((r) => ({ ...r }))),
    late: daWasLate(rows.map((r) => ({ ...r }))),
    provider: daTurn ? daTurn.speaker : null,
    model: daTurn?.model || null,
    steelman: daTurn ? parseSteelman(daTurn.content) : null,
    objections,
    revised: revision !== null,
    ms: daTurn?.ms ?? null,
    rebuttalMs: rebuttal?.ms ?? null,
  };

  // ── Open disagreements ──
  // Deferred objections are the canonical "real and unresolved" signal: the
  // rebuttal brief defines defer as exactly that, and warns against using it
  // as a soft reject. They must never be compressed away.
  const openDisagreements = objections
    .filter((o) => o.ruling === "defer")
    .map((o) => `${o.claim} (test: ${o.test})`);

  const timedTurns = turns.filter((t) => t.ms !== null);
  const totalMs = timedTurns.length
    ? timedTurns.reduce((sum, t) => sum + (t.ms ?? 0), 0)
    : null;

  return {
    complete: isComplete(rows.map((r) => ({ ...r }))),
    rounds,
    // THE ANSWER THAT STANDS, which is not simply the last row of role
    // "synthesis". When the Devil's Advocate lands an accepted objection the
    // engine writes a SECOND synthesis row prefixed "[revised under
    // challenge]", and that revision is what actually shipped to the Owner — the
    // engine's own finalContent is the revision. Showing the original as the
    // answer would display a recommendation the council had already
    // withdrawn, with the correction filed below it as a footnote.
    synthesis:
      revision ??
      (synthesisTurns.length ? synthesisTurns[synthesisTurns.length - 1] : null),
    /** The answer as first written, kept so the change itself is inspectable. */
    original: synthesisTurns.length ? synthesisTurns[0] : null,
    revision,
    da,
    seats,
    openDisagreements,
    totalMs,
    timed: timedTurns.length > 0,
  };
}

/** A recorded non-ruling, which is a different fact from a ruling. */
function rowIsSkip(rows: readonly TurnRow[], id: number): boolean {
  const row = rows.find((r) => r.id === id);
  return row ? row.content.startsWith(DA_SKIP_PREFIX) : false;
}

// ── Formatting helpers, shared by every surface that shows a duration ──

/**
 * A duration a person can compare at a glance.
 *
 * Sub-second stays in milliseconds because that is where the difference
 * between 200ms and 900ms matters; above a second it becomes seconds with one
 * decimal, because "7.7s" is the number that decides a timeout and "7743ms"
 * is not.
 */
export function formatMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/** Human name for a seat key. Falls back to the key itself, never to "unknown". */
const SEAT_NAMES: Record<string, string> = {
  analyst: "Analyst",
  skeptic: "Skeptic",
  visionary: "Visionary",
  openai: "GPT",
  xai: "Grok",
  gemini: "Gemini",
  deepseek: "DeepSeek",
  mistral: "Mistral",
  groq: "Groq",
  cerebras: "Cerebras",
  openrouter: "OpenRouter",
  perplexity: "Perplexity",
  anthropic: "Claude",
  atlas: "ATLAS",
  chair: "Chair",
  rebuttal: "ATLAS, answering",
  [DA_SPEAKER]: "Devil's Advocate",
};

export function seatName(key: string): string {
  return SEAT_NAMES[key] ?? key;
}

/** Whether a seat is one of ATLAS's own internal voices rather than a vendor. */
export function isInternalSeat(key: string): boolean {
  return key === "analyst" || key === "skeptic" || key === "visionary";
}
