/**
 * a.64, items E9 and E10 - what a council session's record is allowed to
 * leave unsaid, which until now was rather a lot.
 *
 * E9 asked why session 29 finished with a synthesis and no Devil's Advocate
 * turn at all. Reading runDaPhase: there are SEVEN paths that end in a
 * "skipped" outcome - the kill switch, solo mode, no eligible seat, the call
 * failing, the call returning nothing, the outer phase timeout, and the
 * catch-all - and **not one of them wrote a row**. The footer told the Owner at the
 * time; the database kept nothing.
 *
 * That is not a cosmetic gap. The four-week DA trial is being scored on
 * "concur out of rulings delivered", and a denominator that silently drops
 * every round where the DA never spoke is not a rate, it is an artefact. It
 * is the same shape as the LIMIT-15 cluster bug and the newThisWeek total: a
 * number that is arithmetically fine and means something other than what it
 * says.
 *
 * So a.64 writes the skip down, and this module is the vocabulary both sides
 * agree on. It is pure so the classifier can be tested without a database.
 */

/** Prefix on the DA's actual ruling. */
export const DA_PREFIX = "[da] ";
/** Prefix on a ruling that arrived after the phase was abandoned (a.48). */
export const DA_LATE_PREFIX = "[late] ";
/** a.64: prefix on a recorded non-ruling, carrying the reason. */
export const DA_SKIP_PREFIX = "[da:skipped] ";
export const DA_SPEAKER = "devils-advocate";

export type DaRecord = "concur" | "objected" | "skipped" | "absent";

export interface TurnLike {
  speaker: string;
  role: string;
  content: string;
  ok: boolean;
}

function daTurns(turns: TurnLike[]): TurnLike[] {
  return turns.filter((t) => t.speaker === DA_SPEAKER);
}

function isRuling(t: TurnLike): boolean {
  return t.content.indexOf(DA_PREFIX) !== -1;
}

/**
 * What the record says the Devil's Advocate did.
 *
 * "absent" means the session predates a.64 or the write itself failed - it is
 * deliberately NOT folded into "skipped", because the whole point of this
 * work is to stop treating "we know it did not run" and "we have no idea"
 * as the same fact.
 *
 * A real ruling outranks a skip when both exist: the outer race can abandon
 * the phase, record the timeout, and then have the call finish anyway and
 * write a late ruling. Both rows are true; the ruling is the outcome.
 */
export function classifyDa(turns: TurnLike[]): DaRecord {
  const mine = daTurns(turns);
  if (!mine.length) return "absent";
  const ruling = mine.find(isRuling);
  if (!ruling) return "skipped";

  // Order matters, and this cost a wrong verdict once already: a rebuttal
  // further down the same text can contain the word CONCUR long after the
  // ruling opened with OBJECTION 1. Ask about objections FIRST.
  if (/OBJECTION\s*\d/.test(ruling.content)) return "objected";
  if (/\bCONCUR\b/.test(ruling.content)) return "concur";
  return "objected";
}

/** The recorded reason a DA phase did not rule, when there is one. */
export function daSkipReason(turns: TurnLike[]): string | null {
  const skip = daTurns(turns).find((t) => t.content.startsWith(DA_SKIP_PREFIX));
  return skip ? skip.content.slice(DA_SKIP_PREFIX.length).trim() || null : null;
}

/** True when the DA ruled but only after the phase had been abandoned. */
export function daWasLate(turns: TurnLike[]): boolean {
  return daTurns(turns).some((t) => t.content.startsWith(DA_LATE_PREFIX));
}

/**
 * E10. A council round that dies mid-flight leaves advisor turns and no
 * synthesis, and nothing distinguishes it from a finished one - sessions 31
 * and 32 are exactly this. The function is killed from outside, so it cannot
 * write its own headstone; the only honest place to notice is on the way
 * back out.
 */
export function isComplete(turns: TurnLike[]): boolean {
  return turns.some((t) => t.role === "synthesis" && t.ok);
}

export interface SessionSummary {
  complete: boolean;
  da: DaRecord;
  daReason: string | null;
  daLate: boolean;
  advisors: number;
}

export function summarise(turns: TurnLike[]): SessionSummary {
  return {
    complete: isComplete(turns),
    da: classifyDa(turns),
    daReason: daSkipReason(turns),
    daLate: daWasLate(turns),
    advisors: turns.filter((t) => t.role === "advisor" && t.speaker !== DA_SPEAKER).length,
  };
}
