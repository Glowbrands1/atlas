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

const LEAD = new Set([
  "ok", "okay", "alright", "right", "so", "well", "atlas", "hey", "thanks", "thank", "you",
]);
const TRAIL = new Set(["atlas", "please", "now", "thanks", "thank", "you", "cheers"]);

/**
 * The commands themselves, as normalised word runs. Each must be the whole
 * utterance apart from a polite lead-in or sign-off. The original
 * "that's all, hang up" is here, plus the shorter things people actually say:
 * on 2026-10-06 the Owner said "Hang up." and ATLAS answered "Goodbye" but the
 * line stayed open, because only the long phrase was recognised.
 */
const CORES: string[][] = [
  ["thats", "all", "hangup"],
  ["thats", "all", "goodbye"],
  ["thats", "all", "bye"],
  ["hangup"],
  ["end", "call"],
  ["end", "the", "call"],
  ["end", "conversation"],
  ["goodbye"],
  ["good", "bye"],
  ["bye"],
  ["bye", "bye"],
];

/** True when the whole utterance is a hang-up command (plus a polite word or two). */
export function isHangUpPhrase(text: string): boolean {
  const words = normalise(text).split(" ").filter(Boolean);
  for (const core of CORES) {
    // find the core run, then require everything around it to be filler
    for (let i = 0; i + core.length <= words.length; i++) {
      if (!core.every((w, k) => words[i + k] === w)) continue;
      const before = words.slice(0, i);
      const after = words.slice(i + core.length);
      if (
        before.length <= 2 &&
        after.length <= 2 &&
        before.every((w) => LEAD.has(w)) &&
        after.every((w) => TRAIL.has(w))
      )
        return true;
    }
  }
  return false;
}
