/**
 * What an ElevenLabs credit actually buys (v0.9 alpha.24, s26).
 *
 * The earlier estimate carried "N credits = about N/1,000 agent-minutes", which
 * assumed 1,000 credits a minute. Their own conversation records disagree:
 *
 *   35s call  ->   260 credits over 0.589 billed minutes  =  442 / min
 *   92s call  -> 1,024 credits over 1.535 billed minutes  =  667 / min
 *
 * So a minute costs somewhere between about 440 and 670 credits depending on
 * how much of it she spends speaking. 550 is the middle of the measured
 * range and is what the app estimates with - clearly labelled as an estimate,
 * because the honest answer is a range, not a number.
 *
 * It matters: at 1,000 the plan looks like four minutes a day, at 550 it is
 * closer to seven. Budgeting against the wrong one changes what they do.
 */
export const EL_CREDITS_PER_MINUTE = 550;
export const EL_CREDITS_PER_MINUTE_RANGE = [440, 670] as const;

/**
 * ElevenLabs' own published rate for this plan: 121k credits is quoted as
 * "~121 min", i.e. 1,000 credits a minute. Her real calls come in cheaper than
 * that - but a plan should never be budgeted against the flattering number, so
 * a.41 reports both and lets the gap speak for itself.
 */
export const EL_CREDITS_PER_MINUTE_PUBLISHED = 1000;

/** Estimated agent-minutes for a credit balance. */
export function elMinutes(credits: number): number {
  return Math.round(credits / EL_CREDITS_PER_MINUTE);
}

/**
 * The same balance as the honest measured RANGE, fewest minutes first.
 * Cheaper credits-per-minute buys MORE minutes, so the bounds invert.
 */
export function elMinutesRange(credits: number): [number, number] {
  const [cheap, dear] = EL_CREDITS_PER_MINUTE_RANGE;
  return [Math.round(credits / dear), Math.round(credits / cheap)];
}

/** What ElevenLabs themselves would say the balance is worth. */
export function elMinutesPublished(credits: number): number {
  return Math.round(credits / EL_CREDITS_PER_MINUTE_PUBLISHED);
}
