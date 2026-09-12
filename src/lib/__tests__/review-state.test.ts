import { describe, it, expect } from "vitest";
import {
  EMPTY_REVIEWS,
  beginReview,
  dismissReview,
  effectiveReviewed,
  failReview,
  nextValueFor,
  retryValueFor,
  rowState,
  settleReview,
} from "../review-state";

const row = (id: number, reviewed = false) => ({ id, reviewed });

describe("beginReview — the click is recorded, nothing is moved", () => {
  it("stores the intent and marks the row unconfirmed", () => {
    const m = beginReview(EMPTY_REVIEWS, 7, true, 1);
    expect(effectiveReviewed(row(7), m)).toBe(true);
    expect(rowState(row(7), m)).toBe("pending");
  });

  it("leaves every other row untouched", () => {
    const m = beginReview(EMPTY_REVIEWS, 7, true, 1);
    expect(rowState(row(8), m)).toBe("idle");
    expect(effectiveReviewed(row(8, false), m)).toBe(false);
  });

  it("does not mutate the map it was given", () => {
    const before = EMPTY_REVIEWS;
    beginReview(before, 1, true, 1);
    expect(before.size).toBe(0);
  });
});

describe("settleReview — success is invisible, but it is not forgotten", () => {
  it("KEEPS the confirmed value as an override", () => {
    // The first implementation deleted the entry here, on the reasoning that
    // the server now owns the value. It does — but the rows this component
    // renders are a SNAPSHOT from page render, not a live view, so deleting
    // the override drops the display back to the pre-write value. The
    // checkbox ticks, the save succeeds, and the tick silently undoes
    // itself, which looks exactly like a failure.
    const m = settleReview(beginReview(EMPTY_REVIEWS, 7, true, 1), 7, 1);
    expect(effectiveReviewed(row(7, false), m)).toBe(true);
  });

  it("draws as an ordinary row — the uncertainty is what goes away", () => {
    const m = settleReview(beginReview(EMPTY_REVIEWS, 7, true, 1), 7, 1);
    expect(rowState(row(7), m)).toBe("idle");
  });

  it("clears a failure mark when a retry succeeds", () => {
    const failed = failReview(beginReview(EMPTY_REVIEWS, 7, true, 1), 7, 1);
    expect(rowState(row(7), failed)).toBe("failed");
    expect(rowState(row(7), settleReview(failed, 7, 1))).toBe("idle");
  });

  it("is a no-op, and identity-stable, for a row that was never pending", () => {
    const m = beginReview(EMPTY_REVIEWS, 1, true, 1);
    expect(settleReview(m, 99, 1)).toBe(m);
    expect(settleReview(EMPTY_REVIEWS, 99, 1).size).toBe(0);
  });
});

describe("failReview — the one state allowed to be loud", () => {
  it("KEEPS the user's value visible instead of snapping it back", () => {
    // A value that reverts with no explanation reads as the click never
    // having registered, so people click again — and the second click is
    // the one that produces a duplicate write.
    const m = failReview(beginReview(EMPTY_REVIEWS, 7, true, 1), 7, 1);
    expect(effectiveReviewed(row(7, false), m)).toBe(true);
    expect(rowState(row(7), m)).toBe("failed");
  });

  it("cannot invent a failure for a row that was never pending", () => {
    const m = failReview(EMPTY_REVIEWS, 7, 1);
    expect(m.size).toBe(0);
    expect(rowState(row(7), m)).toBe("idle");
  });

  it("is cleared by dismissing, falling back to the server value", () => {
    // Dismissing DOES delete the entry — unlike settling. The user has said
    // they accept the write did not happen, so the server value is the
    // right thing to show.
    const failed = failReview(beginReview(EMPTY_REVIEWS, 7, true, 1), 7, 1);
    const done = dismissReview(failed, 7);
    expect(done.size).toBe(0);
    expect(rowState(row(7), done)).toBe("idle");
    expect(effectiveReviewed(row(7, false), done)).toBe(false);
  });
});

describe("effectiveReviewed — local intent wins while it exists", () => {
  it("falls through to the row when there is no entry", () => {
    expect(effectiveReviewed(row(1, true), EMPTY_REVIEWS)).toBe(true);
    expect(effectiveReviewed(row(1, false), EMPTY_REVIEWS)).toBe(false);
  });

  it("overrides the row while pending, including un-reviewing", () => {
    const m = beginReview(EMPTY_REVIEWS, 1, false, 1);
    expect(effectiveReviewed(row(1, true), m)).toBe(false);
  });

  it("keeps overriding after settling, until fresh server data arrives", () => {
    const m = settleReview(beginReview(EMPTY_REVIEWS, 1, false, 1), 1, 1);
    expect(effectiveReviewed(row(1, true), m)).toBe(false);
  });
});

describe("nextValueFor — what the next click sends", () => {
  it("toggles against what is currently DISPLAYED, not what the server holds", () => {
    // Clicking twice quickly must end up back where it started. Computing
    // the next value from row.reviewed instead would send `true` both times.
    const first = beginReview(EMPTY_REVIEWS, 1, nextValueFor(row(1, false), EMPTY_REVIEWS), 1);
    expect(effectiveReviewed(row(1, false), first)).toBe(true);

    const second = beginReview(first, 1, nextValueFor(row(1, false), first), 2);
    expect(effectiveReviewed(row(1, false), second)).toBe(false);
    expect(rowState(row(1), second)).toBe("pending");
  });

  it("stays a toggle on a FAILED row — it flips from what is shown", () => {
    // A failed row displays the user's unsaved intent. Making a second click
    // mean "retry" would render a checkbox showing ON that does not turn OFF
    // when clicked, which makes every click unpredictable. Retrying is a
    // separate control; see retryValueFor.
    const failed = failReview(beginReview(EMPTY_REVIEWS, 1, true, 1), 1, 1);
    expect(effectiveReviewed(row(1, false), failed)).toBe(true);
    expect(nextValueFor(row(1, false), failed)).toBe(false);
  });
});

describe("retryValueFor — the explicit recovery path", () => {
  it("re-sends the value the failed write was trying to save", () => {
    const failed = failReview(beginReview(EMPTY_REVIEWS, 1, true, 1), 1, 1);
    expect(retryValueFor(row(1), failed)).toBe(true);
  });

  it("retries a failed UN-review as an un-review", () => {
    const failed = failReview(beginReview(EMPTY_REVIEWS, 1, false, 1), 1, 1);
    expect(retryValueFor(row(1), failed)).toBe(false);
  });

  it("is null when there is nothing to retry", () => {
    // A pending row is still trying; a settled row succeeded; an untouched
    // row was never asked. Offering "Retry" on any of them is offering an
    // action with no meaning.
    expect(retryValueFor(row(1), EMPTY_REVIEWS)).toBeNull();
    expect(retryValueFor(row(1), beginReview(EMPTY_REVIEWS, 1, true, 1))).toBeNull();
    expect(
      retryValueFor(row(1), settleReview(beginReview(EMPTY_REVIEWS, 1, true, 1), 1, 1))
    ).toBeNull();
  });
});

describe("sequencing — two clicks on one row", () => {
  // All three of these are silent failures. Nothing throws; the row simply
  // reports something that is not true.

  it("an OLDER response cannot clear the marker on a NEWER click", () => {
    // Click, click again, then the first request answers. Without the seq
    // check the row reads as saved while the second write is still in
    // flight.
    let m = beginReview(EMPTY_REVIEWS, 1, true, 1);
    m = beginReview(m, 1, false, 2);
    m = settleReview(m, 1, 1); // the stale one lands
    expect(rowState(row(1), m)).toBe("pending");
    expect(effectiveReviewed(row(1, false), m)).toBe(false);
  });

  it("an OLDER failure cannot mark a row whose newer write succeeded", () => {
    let m = beginReview(EMPTY_REVIEWS, 1, true, 1);
    m = beginReview(m, 1, false, 2);
    m = settleReview(m, 1, 2); // the newer one lands, successfully
    m = failReview(m, 1, 1); // the older one then fails
    expect(rowState(row(1), m)).toBe("idle");
  });

  it("the newest response is the one that counts", () => {
    let m = beginReview(EMPTY_REVIEWS, 1, true, 1);
    m = beginReview(m, 1, false, 2);
    m = settleReview(m, 1, 2);
    expect(rowState(row(1), m)).toBe("idle");
    expect(effectiveReviewed(row(1, true), m)).toBe(false);
  });

  it("a response for a row with no entry at all is ignored", () => {
    expect(settleReview(EMPTY_REVIEWS, 9, 1).size).toBe(0);
    expect(failReview(EMPTY_REVIEWS, 9, 1).size).toBe(0);
  });
});

