/**
 * "Hey ATLAS" - the decision, kept apart from the page so it can be tested.
 *
 * The browser's speech recognition decides what it heard, and it hears the
 * word "Atlas" as a handful of near-misses ("at last", "atlus", "at less").
 * Matching only the exact spelling meant a perfectly good "Hey Atlas" could be
 * heard, transcribed slightly wrong, and ignored without a word.
 *
 * Still strict about the lead-in: a bare near-miss like "at last" on its own is
 * ordinary English ("we got there at last") and must not start a call. Only the
 * exact word "Atlas" may open an utterance without "hey".
 */

// String.raw keeps the backslashes literal, so \s and \b reach the regex intact.
const NAME = String.raw`(?:atlas|atlus|atlast|attlas|adlas|at\s?las|at\s?lass|at\s?less|at\s?last)`;
const WITH_LEAD = new RegExp(String.raw`\b(?:hey|hay|hi|ok|okay)[\s,.!?]+${NAME}\b`);
const BARE = /^\s*atlas\b/;

export function isWakePhrase(text: string): boolean {
  const t = text.toLowerCase().replace(/[’']/g, "");
  return WITH_LEAD.test(t) || BARE.test(t);
}
