/**
 * Who this hub belongs to.
 *
 * The starter kit wrote "the Owner" into every user-visible string, which is
 * correct for a kit that does not know whose it is and wrong the moment it is
 * deployed — the home page greeted its actual owner with "Good evening, the
 * Owner." They noticed, which is the only review that matters for copy.
 *
 * One env var, one default, one place to change it. `OWNER_NAME` is read at
 * module scope: it is a display string, not a secret, and it must be identical
 * on every render so the greeting does not flicker between server and client.
 *
 * Prompts are deliberately NOT changed to a first name — "the Owner" reads as
 * a role to the model and keeps the identity prompt stable and cacheable. This
 * is for what a human sees.
 */
/**
 * NEXT_PUBLIC_ first, because this string is read in client components (the
 * login screen among them) where a bare `process.env.OWNER_NAME` is
 * `undefined` at run time — the override would have silently done nothing
 * there while appearing to work on the server-rendered pages. Plain
 * OWNER_NAME still wins on the server if only that one is set.
 */
export const OWNER_NAME =
  process.env.NEXT_PUBLIC_OWNER_NAME?.trim() || process.env.OWNER_NAME?.trim() || "Owner";

/**
 * The possessive form, handling a name already ending in s ("Chris' hub").
 * Small thing, but the alternative is "Chris's" vs "Chris'" being wrong in
 * whichever direction for the rest of the app's life.
 */
export const OWNER_POSSESSIVE = /s$/i.test(OWNER_NAME) ? `${OWNER_NAME}'` : `${OWNER_NAME}'s`;
