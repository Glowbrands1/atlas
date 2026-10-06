/**
 * The spoken way out of a call: "that's all, hang up".
 *
 * Both voice engines log every thing the Owner says through voiceTurn(), and the
 * Voice page listens there (onVoiceTurn). This file is the pure decision -
 * "was that the hang-up command?" - kept apart from the page so it can be
 * tested without a browser.
 *
 * It is deliberately strict. A phrase that ends a call must not fire on a
 * sentence that merely contains those words ("tell her that's all, hang up the
 * phone is the old way"), so the WHOLE utterance has to be the command, with
 * only a short polite lead-in or sign-off allowed around it.
 */

/** Lower-case, drop punctuation and apostrophes, collapse spaces. */
function normalise(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’']/g, "") // that's -> thats
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\bhang\s*up\b/g, "hangup") // "hang up" and "hangup" are one thing
    .replace(/\bthat\s+is\b/g, "thats") // "that is all" -> "thats all"
    .replace(/\s+/g, " ")
    .trim();
}

const LEAD = new Set(["ok", "okay", "alright", "right", "so", "well", "atlas", "hey"]);
const TRAIL = new Set(["atlas", "please", "now", "thanks", "thank", "you", "cheers"]);

/** True when the whole utterance is "that's all, hang up" (plus a polite word or two). */
export function isHangUpPhrase(text: string): boolean {
  const words = normalise(text).split(" ").filter(Boolean);
  const core = ["thats", "all", "hangup"];
  // find the core run, then require everything around it to be filler
  for (let i = 0; i + core.length <= words.length; i++) {
    if (core.every((w, k) => words[i + k] === w)) {
      const before = words.slice(0, i);
      const after = words.slice(i + core.length);
      return (
        before.length <= 2 &&
        after.length <= 2 &&
        before.every((w) => LEAD.has(w)) &&
        after.every((w) => TRAIL.has(w))
      );
    }
  }
  return false;
}
