import type { ReactNode } from "react";

/**
 * The settings workspace's own primitives.
 *
 * WHY NOT components/ui.tsx. Card, PageHeader, SectionLabel and StatusPill
 * are drawn in literal Tailwind colours — `bg-emerald-500/10`,
 * `text-zinc-100` — which are COLOURS, not roles. Under the a.80 Ember
 * restyle those class names were rebound to render something other than what
 * they say, and none of them can follow a theme: on a light surface a
 * StatusPill renders near-white text. Reusing them here would have produced
 * a page that was half rebuilt and looked broken in one theme, which is the
 * exact failure the legacy well exists to prevent.
 *
 * So these are the same ideas redrawn on the token layer, and they are
 * deliberately LOCAL to /settings rather than promoted to components/. The
 * shared file is still serving fourteen un-rebuilt routes; promoting a token
 * version into it would mean either two components with one name or breaking
 * every page that has not been rebuilt yet. finances-view.tsx made the same
 * call for the same reason. When the last route is rebuilt, these and the
 * fin-* equivalents merge — that is a deliberate, later, single commit.
 *
 * No hooks, no state, no directive: every one of these is a pure function of
 * its props, so they render in a server component and a client component
 * alike, and they are testable without mounting a page.
 */

export type Tone = "ok" | "warn" | "danger" | "accent";

/** Tiny className joiner. Local so this file imports nothing from ui.tsx. */
export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

export function Card({
  title,
  action,
  children,
  labelledBy,
}: {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
  labelledBy?: string;
}) {
  return (
    <section className="set-card" aria-labelledby={labelledBy}>
      {title && (
        <div className="set-card-head">
          <h3 id={labelledBy}>{title}</h3>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * A label/value row.
 *
 * `tone` colours the value AND prints a mark in front of it (see
 * .set-value[data-tone] in settings.css). That pairing is the rule, not a
 * flourish: --ok and --warn are the same grey on a monochrome print and to a
 * red-green colour-blind reader, so a row whose only signal was the hue said
 * nothing at all to either.
 */
export function Row({
  label,
  value,
  tone,
}: {
  label: string;
  value: ReactNode;
  tone?: Tone;
}) {
  return (
    <div className="set-row">
      <span className="set-label">{label}</span>
      <span className="set-value" data-tone={tone}>
        {value}
      </span>
    </div>
  );
}

export function Rows({ children }: { children: ReactNode }) {
  return <div className="set-rows">{children}</div>;
}

export function Pill({ tone, children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className="set-pill" data-tone={tone}>
      {children}
    </span>
  );
}

/**
 * A tinted box that always says its own state in words.
 *
 * `word` is required rather than optional on purpose — an untoned callout
 * passes no word, but a toned one cannot be built without stating what the
 * tone means.
 */
export function Callout({
  tone,
  word,
  children,
  action,
}: {
  tone?: Exclude<Tone, "accent">;
  word?: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="set-callout" data-tone={tone}>
      <p>
        {word && <b>{word}. </b>}
        {children}
      </p>
      {action}
    </div>
  );
}

/**
 * A proportion, drawn as a length AND stated as a number.
 *
 * `label` is not decoration: a bar is a length, and a length is unreadable
 * to anyone using a screen reader, and unreliable on a greyscale print. The
 * accessible name carries the real figure.
 */
export function Meter({
  fraction,
  label,
  tone,
  slim,
}: {
  fraction: number;
  label: string;
  tone?: "warn";
  slim?: boolean;
}) {
  const pct = Math.max(0, Math.min(100, Math.round(fraction * 100)));
  return (
    <div
      className={cx("set-meter", slim && "set-meter--slim")}
      role="img"
      aria-label={label}
    >
      {/* Inline width on the FILL itself, never a custom property on the
          track — a custom property inherits to every descendant, so one
          change would restyle the subtree. Never animated. */}
      <div className="set-meter-fill" data-tone={tone} style={{ width: pct + "%" }} />
    </div>
  );
}

export function Tiles({ children }: { children: ReactNode }) {
  return <dl className="set-tiles">{children}</dl>;
}

/**
 * One headline figure. The VALUE comes first in the DOM and the caption
 * second, which is the order a definition list wants and the order the eye
 * reads a dashboard in.
 */
export function Tile({ caption, value }: { caption: string; value: string }) {
  return (
    <div className="set-tile">
      <dd title={value}>{value}</dd>
      <dt>{caption}</dt>
    </div>
  );
}

export function RoomHead({ title, blurb }: { title: string; blurb: string }) {
  return (
    <header className="set-room-head">
      <h2>{title}</h2>
      <p>{blurb}</p>
    </header>
  );
}
