/**
 * a.59, item E6 - small pure helpers for numbers the check reports, so the
 * numbers can be asserted without a database.
 *
 * E6 was filed as "newThisWeek equals the total memory count". Reading the
 * query first: it is not wrong. It says created_at > now() - interval
 * '7 days', and it means it. The two numbers are equal because every memory
 * ATLAS has is less than seven days old.
 *
 * That makes this a different bug from the LIMIT 15 cluster one it was filed
 * next to. That number was a cap wearing a count's name. This one is
 * accurate and unreadable: 1,068 new this week looks like explosive growth
 * and is actually just the corpus existing. It will silently start meaning
 * something else the moment ATLAS is eight days old, with no code change to
 * mark the transition - which is the shape of "a fact with a shelf life,
 * stated as if it had none".
 *
 * So the fix is not the query. It is making the number say which of the two
 * things it currently is.
 */

export interface MemoryWindow {
  /** Memories created inside the window. */
  newInWindow: number;
  /** Every memory on file. */
  total: number;
  /** Age of the oldest memory, in whole days. */
  oldestDays: number;
  /** The window itself, in days. */
  windowDays: number;
}

/**
 * A sentence to hang next to newThisWeek, or null when the number speaks for
 * itself. Null is the normal, healthy answer - this only fires while the
 * corpus is younger than the window it is being measured against.
 */
export function describeMemoryWindow(w: MemoryWindow): string | null {
  if (w.total <= 0) return "no memories on file yet";
  if (w.oldestDays >= w.windowDays) return null;
  if (w.newInWindow >= w.total)
    return (
      "every memory on file is inside this window - the whole corpus is " +
      w.oldestDays +
      " day(s) old, so this is the total, not a week of growth"
    );
  return (
    "the oldest memory is " +
    w.oldestDays +
    " day(s) old, younger than the " +
    w.windowDays +
    "-day window, so this is not yet a rate"
  );
}
