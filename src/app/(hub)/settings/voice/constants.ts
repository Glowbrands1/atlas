/**
 * Voice-room constants.
 *
 * CLIENT_RATE mirrors EL_OUT_RATE in src/lib/agents.ts and the two must
 * always move together: the agent is told what sample rate to speak at, and
 * the browser is told what rate to decode at. A disagreement does not throw
 * — she simply plays back slow and low, on every call, until someone
 * notices. That is exactly the class of failure this room is written to make
 * visible, so the mismatch is checked in two places: the makeup card reports
 * it, and the lab refuses to apply a format that would create it.
 */
export const CLIENT_RATE = 24000;

export const MODELS = [
  { id: "eleven_v3_conversational", label: "v3 conversational — expressive, newest" },
  { id: "eleven_flash_v2_5", label: "Flash v2.5 — faster, less expressive" },
  { id: "eleven_flash_v2", label: "Flash v2 — fastest, plainest" },
  { id: "eleven_multilingual_v2", label: "Multilingual v2" },
];

export const FORMATS = ["pcm_24000", "pcm_22050", "pcm_16000"];

export const EAGERNESS = [
  { id: "eager", label: "Eager — answers sooner, may clip you" },
  { id: "normal", label: "Normal" },
  { id: "patient", label: "Patient — waits longer, never clips you" },
];

/** True when a chosen output format would not match what the app decodes. */
export function formatMismatches(format: string, clientRate = CLIENT_RATE): boolean {
  return Number(format.replace(/[^0-9]/g, "")) !== clientRate;
}
