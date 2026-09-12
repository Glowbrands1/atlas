/**
 * a.86 - what the voice pill says, decided in one pure place.
 *
 * Two of the Owner's five asks live here. (3) The pill used to lead with the
 * engine name ("ElevenLabs · Listening") - a fact that matters to whoever is
 * debugging and to nobody who is talking. It now says the one thing that
 * matters (Listening / Thinking / Speaking), and says "Backup voice" after a
 * failover instead of just sounding different. The engine name is still
 * available behind the Voice diagnostics switch in Settings. (4) ElevenLabs
 * minutes: Auto Top Up is OFF on that account, so at zero she stops
 * mid-sentence. The remaining minutes ride on the pill once they are low,
 * and at five she says so out loud, once.
 */

export type MinutesBand = "ok" | "low" | "critical" | "empty";

/** Warn at 20, louder at 10, spoken at 5, silent at 0. */
export const MINUTES_LOW = 20;
export const MINUTES_CRITICAL = 10;
export const MINUTES_SPOKEN = 5;

export function minutesBand(minutes: number | null): MinutesBand {
  if (minutes === null || !Number.isFinite(minutes)) return "ok";
  if (minutes <= 0) return "empty";
  if (minutes <= MINUTES_CRITICAL) return "critical";
  if (minutes <= MINUTES_LOW) return "low";
  return "ok";
}

export interface PillInput {
  paused: boolean;
  /** Listening | Thinking | Speaking */
  label: string;
  engine: "el" | "rt" | null;
  /** true once a call has moved engines mid-flight */
  failedOver: boolean;
  /** Voice diagnostics switch in Settings - shows the engine name */
  diagnostics: boolean;
  /** estimated ElevenLabs minutes left, null when unknown or not on EL */
  minutes: number | null;
}

/** The visible pill text. */
export function pillText(i: PillInput): string {
  if (i.paused) return "Paused — tap to resume";
  const parts: string[] = [];
  if (i.failedOver && i.engine === "rt") parts.push("Backup voice");
  else if (i.diagnostics && i.engine)
    parts.push(i.engine === "el" ? "ElevenLabs" : "Built-in");
  parts.push(i.label);
  if (i.engine === "el" && minutesBand(i.minutes) !== "ok")
    parts.push(
      i.minutes !== null && i.minutes > 0
        ? `${Math.round(i.minutes)} min left`
        : "out of minutes"
    );
  return parts.join(" · ");
}

/** The sentence she says once at the spoken threshold. */
export function minutesWarning(minutes: number): string {
  const m = Math.max(1, Math.round(minutes));
  return `Heads up — about ${m} minute${m === 1 ? "" : "s"} of my ElevenLabs voice left this month. I'll switch to the backup voice when it runs out.`;
}

/** Should the spoken warning fire now? Exactly once per call, at or under the threshold. */
export function shouldSpeakWarning(
  minutes: number | null,
  alreadySpoken: boolean
): boolean {
  return (
    !alreadySpoken &&
    minutes !== null &&
    Number.isFinite(minutes) &&
    minutes > 0 &&
    minutes <= MINUTES_SPOKEN
  );
}
