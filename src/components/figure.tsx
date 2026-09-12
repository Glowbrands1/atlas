"use client";

import { useState } from "react";

/**
 * A number that CHANGES without lying about what it was.
 *
 * The thing this exists to prevent: a count-up. Animating $0 → $4,182 over
 * 800ms displays somewhere around fifty numbers, and every single one of
 * them is false. $1,730 was never the Owner's balance. On a page about money that
 * is not a flourish, it is the interface stating figures that are not true,
 * and it is worst exactly where it is most tempting — the big headline
 * total, the one number a person actually reads.
 *
 * There is also a mechanical cost: a tweened numeral re-measures text on
 * every frame, because the string width changes as digits change, so it
 * relayouts sixty times a second to animate one label.
 *
 * The honest transition between two true numbers is a CROSS-FADE. The old
 * value fades out, the new one fades in, and at no point is a value on
 * screen that was not real. Exactly two strings are ever rendered.
 *
 * The outgoing copy is absolutely positioned so it cannot affect layout,
 * and aria-hidden so a screen reader is not read two totals.
 */
export function Figure({
  value,
  format,
  className,
  live = false,
}: {
  /** The underlying number. Compared by identity — pass cents, not a string. */
  value: number;
  format: (value: number) => string;
  className?: string;
  /**
   * Announce the change. On for a headline total that changes in response
   * to something the user did (a filter), off for the hundred figures in a
   * list, which would otherwise announce as one enormous sentence.
   */
  live?: boolean;
}) {
  // Derived-during-render rather than an effect: an effect would paint one
  // frame of the new value with no outgoing copy, which is a flicker instead
  // of a cross-fade. The update is conditional, so it terminates.
  const [shown, setShown] = useState({ value, seq: 0 });
  const [outgoing, setOutgoing] = useState<{ value: number; seq: number } | null>(null);

  if (shown.value !== value) {
    setOutgoing(shown);
    setShown({ value, seq: shown.seq + 1 });
  }

  return (
    <span
      className={className ? `figure ${className}` : "figure"}
      aria-live={live ? "polite" : undefined}
    >
      {outgoing && (
        <span
          key={`out-${outgoing.seq}`}
          className="figure-out"
          aria-hidden="true"
          // Cleared on animationend rather than a timer: a timer and a CSS
          // duration are two numbers that have to agree forever, and under
          // prefers-reduced-motion the CSS one changes and the timer does not.
          onAnimationEnd={() => setOutgoing(null)}
        >
          {format(outgoing.value)}
        </span>
      )}
      <span key={`in-${shown.seq}`} className="figure-in">
        {format(shown.value)}
      </span>
    </span>
  );
}

export default Figure;
