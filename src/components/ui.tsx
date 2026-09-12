import type { ReactNode } from "react";

/** Tiny className joiner. */
export function cn(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}

/**
 * A tile. `glass` is the Ember-era name and is kept because tests and forty
 * call sites know it; the LOOK is the Hub B tile — opaque panel, hairline
 * border, 16px radius — drawn in globals.css.
 */
export function Card({
  children,
  className,
  hover = false,
}: {
  children: ReactNode;
  className?: string;
  hover?: boolean;
}) {
  return (
    <div className={cn("glass rounded-2xl", hover && "glass-hover", className)}>
      {children}
    </div>
  );
}

/**
 * The band at the top of every page (s07, Hub B): an optional mono eyebrow,
 * a big light headline, one line of context, and the page's actions on the
 * right. Styles live in styles/hub.css. The eyebrow is a span on purpose —
 * ui.test.tsx counts paragraphs to prove "no sub, no sub paragraph".
 */
export function PageHeader({
  title,
  sub,
  eyebrow,
  actions,
}: {
  title: ReactNode;
  sub?: string;
  eyebrow?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="band animate-in">
      <div className="band-copy">
        {eyebrow && (
          <span className="eyebrow band-eyebrow">
            <span className="band-dot" aria-hidden="true" />
            {eyebrow}
          </span>
        )}
        <h1 className="band-title">{title}</h1>
        {sub && <p className="band-sub">{sub}</p>}
      </div>
      {actions && <div className="band-actions">{actions}</div>}
    </div>
  );
}

/** One figure in a band: mono label over a large light number. */
export function Stat({
  label,
  value,
  unit,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
}) {
  return (
    <div className="band-stat">
      <span className="eyebrow">{label}</span>
      <div className="band-stat-v">
        {value}
        {unit && <small>{unit}</small>}
      </div>
    </div>
  );
}

export function SectionLabel({ children }: { children: ReactNode }) {
  return <p className="eyebrow tile-label">{children}</p>;
}

export function EmptyState({
  icon,
  title,
  sub,
  children,
}: {
  icon?: ReactNode;
  title: string;
  sub?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
      {icon && <div className="mb-1 text-zinc-600">{icon}</div>}
      <p className="text-sm font-medium text-zinc-300">{title}</p>
      {sub && <p className="max-w-sm text-xs leading-relaxed text-zinc-500">{sub}</p>}
      {children}
    </div>
  );
}

export function StatusPill({
  tone,
  children,
}: {
  tone: "green" | "amber" | "zinc" | "sky";
  children: ReactNode;
}) {
  const tones = {
    green: "bg-emerald-500/10 text-emerald-300 border-emerald-500/25",
    amber: "bg-amber-500/10 text-amber-300 border-amber-500/25",
    zinc: "bg-zinc-500/10 text-zinc-400 border-zinc-500/25",
    sky: "bg-sky-500/10 text-sky-300 border-sky-500/25",
  } as const;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
        tones[tone]
      )}
    >
      {children}
    </span>
  );
}

/* The ice accent is a LIGHT colour, so a filled button takes dark text —
   the opposite polarity from the Ember-era mid-blue with white text. */
export const btnPrimary =
  "inline-flex items-center justify-center gap-2 rounded-full bg-emerald-400 px-4 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-300 disabled:opacity-40 disabled:hover:bg-emerald-400";

export const btnGhost =
  "inline-flex items-center justify-center gap-2 rounded-full border border-zinc-700 bg-transparent px-4 py-2 text-sm font-medium text-zinc-300 transition hover:border-emerald-500/60 hover:text-zinc-100";

export const inputBase =
  "rounded-xl border border-zinc-800 bg-zinc-950/60 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 outline-none transition focus:border-emerald-400/60";

export function Dots() {
  return (
    <span className="dot-pulse" aria-label="ATLAS is thinking">
      <span />
      <span />
      <span />
    </span>
  );
}

export function ImportanceDots({ n }: { n: number }) {
  return (
    <span className="inline-flex items-center gap-[3px]" title={`importance ${n}/5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span
          key={i}
          className={cn(
            "h-1 w-1 rounded-full",
            i <= n ? "bg-emerald-400/80" : "bg-zinc-700"
          )}
        />
      ))}
    </span>
  );
}

/** Single-hue horizontal bar (identity carried by the row label, not color). */
export function BarRow({
  label,
  value,
  max,
  pct,
}: {
  label: string;
  value: number;
  max: number;
  pct: number;
}) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-24 shrink-0 truncate text-xs text-zinc-300">{label}</span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-800">
        <div
          className="bar-grow h-full rounded-full bg-gradient-to-r from-emerald-500 to-emerald-400"
          style={{ width: `${max > 0 ? Math.max(4, (value / max) * 100) : 0}%` }}
        />
      </div>
      <span className="w-16 shrink-0 text-right font-mono text-[10.5px] tabular-nums text-zinc-500">
        {value} · {pct}%
      </span>
    </div>
  );
}

export function timeAgo(iso: string | Date | null | undefined): string {
  if (!iso) return "never";
  const then = typeof iso === "string" ? new Date(iso) : iso;
  const s = Math.floor((Date.now() - then.getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return then.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** GET a JSON endpoint; rejects on any non-2xx so callers catch once. */
export function getJSON<T = unknown>(url: string): Promise<T> {
  return fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status}`))));
}

/** POST/PATCH/DELETE JSON with the boilerplate headers handled. */
export function sendJSON(
  url: string,
  body: unknown,
  method: "POST" | "PATCH" | "PUT" | "DELETE" = "POST"
): Promise<Response> {
  return fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
