/**
 * Optimistic state for the review toggle, as a pure data structure.
 *
 * THE RULE THIS ENCODES: optimistic state is NON-SPATIAL.
 *
 * The tempting implementation of "mark reviewed" is to move the row — into a
 * Reviewed group, out of an Unreviewed list, up or down a sort. It feels
 * responsive and it is the wrong thing, because the row moves twice: once
 * optimistically and once when the server answers. If the server disagrees
 * it moves a third time, back. The reader is now hunting for a row they had
 * already started reading, and every row below it has shifted underneath
 * their finger.
 *
 * So the row does not move. It appears in its FINAL position immediately and
 * stays there. Uncertainty is carried by opacity alone (1.0 -> 0.6), which
 * is the one channel that can say "not confirmed" without making any claim
 * about where the row belongs. Confirmation releases the opacity and moves
 * nothing — success is the common case and the common case should be
 * invisible.
 *
 * Failure is the one state allowed to be loud, and it carries a second,
 * non-colour signal (a left rule) so it survives greyscale and forced
 * colours. It also keeps the user's intended value visible rather than
 * silently reverting, because a value that snaps back with no explanation
 * reads as the click not having registered — so people click again.
 *
 * Pure and framework-free: every transition below is testable without
 * mounting anything or waiting for a network.
 */

/** How the ROW is drawn. "settled" is not here on purpose — see below. */
export type RowState = "idle" | "pending" | "failed";

export interface ReviewEntry {
  /** What the user asked for. Shown throughout, including while failed. */
  next: boolean;
  state: "pending" | "failed" | "settled";
  /**
   * Which click this entry belongs to, per row, monotonically increasing.
   *
   * Without it every in-flight request for a row is interchangeable, and
   * three things go wrong the moment someone double-clicks. The OLDER
   * response clears the pending marker while the newer request is still in
   * flight, so the row reads as saved when nothing has confirmed it. An
   * older FAILURE marks the row failed even though the newer write landed.
   * And a stale success can overwrite a newer intent. All three are silent.
   *
   * Every transition below takes the seq it is answering and ignores anything
   * that is not the newest.
   */
  seq: number;
}

export type ReviewMap = ReadonlyMap<number, ReviewEntry>;

export const EMPTY_REVIEWS: ReviewMap = new Map();

/** The user clicked. Record the intent, the click's seq, and mark it unconfirmed. */
export function beginReview(
  map: ReviewMap,
  id: number,
  next: boolean,
  seq: number
): ReviewMap {
  const out = new Map(map);
  out.set(id, { next, state: "pending", seq });
  return out;
}

/** True when this response is answering the click the row is actually waiting on. */
function isCurrent(map: ReviewMap, id: number, seq: number): boolean {
  const entry = map.get(id);
  return entry !== undefined && entry.seq === seq;
}

/**
 * The server agreed. The entry STAYS, marked settled.
 *
 * The first version of this deleted the entry, reasoning that once the
 * server owns the value a local copy can only go stale. That reasoning is
 * wrong here and a test caught it: the rows this component renders are a
 * SNAPSHOT taken when the page was rendered, not a live view. Deleting the
 * override drops the display back to `row.reviewed` as it was BEFORE the
 * write — so the checkbox ticks, the save succeeds, and the tick then
 * silently undoes itself. Which reads, exactly, as the save having failed.
 *
 * So the confirmed value is kept as an override, and stops being one when
 * fresh server data arrives and the component is re-mounted with it. What
 * DOES go away is the visual uncertainty: rowState reports "idle" for a
 * settled entry, so the opacity releases and nothing else changes.
 */
export function settleReview(map: ReviewMap, id: number, seq: number): ReviewMap {
  if (!isCurrent(map, id, seq)) return map;
  const entry = map.get(id) as ReviewEntry;
  const out = new Map(map);
  out.set(id, { next: entry.next, state: "settled", seq });
  return out;
}

/** The server refused or the network did. Keep the intent, flag the row. */
export function failReview(map: ReviewMap, id: number, seq: number): ReviewMap {
  if (!isCurrent(map, id, seq)) return map;
  const entry = map.get(id) as ReviewEntry;
  const out = new Map(map);
  out.set(id, { next: entry.next, state: "failed", seq });
  return out;
}

/** The user acknowledged the failure; fall back to whatever the server says. */
export function dismissReview(map: ReviewMap, id: number): ReviewMap {
  if (!map.has(id)) return map;
  const out = new Map(map);
  out.delete(id);
  return out;
}

/** What the checkbox should show: the local intent if there is one, else truth. */
export function effectiveReviewed(
  row: { id: number; reviewed: boolean },
  map: ReviewMap
): boolean {
  return map.get(row.id)?.next ?? row.reviewed;
}

/**
 * How to DRAW the row. A settled entry is still an override on the value,
 * but it carries no uncertainty any more, so it draws as an ordinary row —
 * success is the common case and the common case should be invisible.
 */
export function rowState(row: { id: number }, map: ReviewMap): RowState {
  const state = map.get(row.id)?.state;
  return state === undefined || state === "settled" ? "idle" : state;
}

/**
 * What the TOGGLE sends. Always the opposite of what is on screen.
 *
 * This looks trivial and it was briefly wrong in an interesting way. A failed
 * row keeps the user's unsaved intent visible, so it was tempting to make a
 * second click mean "retry" and re-send the same value. That makes the
 * control lie: it renders as a checkbox showing ON, and clicking it does not
 * turn it OFF. A toggle that sometimes is not a toggle is worse than a failed
 * write, because now the user cannot predict ANY click.
 *
 * So the toggle stays a toggle, and retrying gets its own control — see
 * retryValueFor. The failure path needs an explicit affordance anyway: making
 * the user infer it from a checkbox that already looks wrong is how they end
 * up clicking twice and sending the opposite of what they wanted.
 */
export function nextValueFor(
  row: { id: number; reviewed: boolean },
  map: ReviewMap
): boolean {
  return !effectiveReviewed(row, map);
}

/**
 * What an explicit Retry should send: the value the failed write was trying
 * to save. Null when the row is not in a failed state and there is nothing
 * to retry.
 */
export function retryValueFor(
  row: { id: number },
  map: ReviewMap
): boolean | null {
  const entry = map.get(row.id);
  return entry?.state === "failed" ? entry.next : null;
}
