/**
 * The Owner's own email addresses.
 *
 * The starter kit hard-coded `owner.personal@example.com` and
 * `owner.work@example.com` into the Integrations room and then, in the OAuth
 * callback, decided an account's label with
 *
 *   const label = email.includes("owner.work") ? "work" : "personal";
 *
 * Both are placeholders, and together they made a bug with no error message:
 * the room matched a connected account by `acct.email === t.hint`, so after
 * Owner connected their real Gmail the tile kept saying "Connect" forever — the
 * account WAS connected, syncing, and storing a refresh token, and the only
 * page that reports on it said it was not. A green-light-over-a-dead-subsystem
 * failure in reverse: a red light over a working one.
 *
 * The label was the same placeholder in a second costume. No real address
 * contains "owner.work", so every account — including the work one — was
 * stored as "personal".
 *
 * Two constants and one function, so the address exists once. `NEXT_PUBLIC_`
 * because the Integrations room is a client component: a bare `process.env`
 * read there is `undefined` at run time, which is precisely the sort of quiet
 * wrong value this file exists to stop.
 */
export const PERSONAL_EMAIL =
  process.env.NEXT_PUBLIC_OWNER_PERSONAL_EMAIL?.trim() || "owner.personal@example.com";

export const WORK_EMAIL =
  process.env.NEXT_PUBLIC_OWNER_WORK_EMAIL?.trim() || "owner.work@example-company.com";

/**
 * Which of the two an address is. Compared whole and case-insensitively —
 * Google returns the canonical casing, which need not match what is typed
 * here, and a substring test is what produced the original bug.
 *
 * Anything unrecognised is "personal". That is the safe direction: a stray
 * account shows up as an extra personal one rather than silently claiming to
 * be the work account and being synced as it.
 */
export function labelFor(email: string): "work" | "personal" {
  return email.trim().toLowerCase() === WORK_EMAIL.toLowerCase() ? "work" : "personal";
}
