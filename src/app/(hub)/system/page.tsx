"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import SubNav from "@/components/subnav";
import { PageHeader, SectionLabel, StatusPill, getJSON } from "@/components/ui";
import { IconArrowUpRight } from "@/components/icons";
import DeepCheck from "@/components/deepcheck";
import DaveCheck from "@/components/davecheck";
import type { MapNode, MapLink, NodeKind } from "@/lib/systemmap";
import type { TokenPrice } from "@/lib/pricing";
import { KIND } from "@/lib/mapkinds";

/**
 * /system - the whole makeup of ATLAS as one connected diagram (s26, the Owner's ask).
 *
 * Every box is a real part of her: a page, a library, an outside engine, a
 * model, a table, a guard. Lines down the tree are "is made of"; the dashed
 * lines across it are the relationships that break the tree - the voice
 * bridge reaching back into Claude, the tool registry reaching out into their
 * calendar. Click anything to see what it is, what it costs, what state it
 * is in, and which files it is.
 *
 * Layout is a plain tidy-tree computed here rather than a graph library:
 * deterministic, no dependency, and it renders identically every time.
 */

interface SystemPayload {
  nodes: MapNode[];
  links: MapLink[];
  live: Record<string, unknown>;
  env: { key: string; what: string; critical: boolean; present: boolean }[];
  /**
   * Unit prices, stated in src/lib/pricing.ts with the page and the day they
   * were read. No vendor exposes a pricing API, so this cannot be live - but
   * it can be dated, which is the next most honest thing.
   */
  pricing?: {
    tokens: Record<string, TokenPrice>;
    voice: Record<string, Record<string, unknown>>;
    platforms: {
      id: string;
      name: string;
      price: string;
      balance: string;
      limits: readonly string[];
      console: string;
    }[];
    checkedOn: string;
  };
  generatedAt: string;
}

const COL_W = 232;
const ROW_H = 46;
const BOX_W = 196;
const BOX_H = 34;
/**
 * How far the map moves per pixel of hand, once the SVG-unit conversion has
 * already made it 1:1. Above 1 the diagram runs slightly ahead of the cursor,
 * which is what makes a big map feel quick to scan rather than sticky.
 */
const PAN_GAIN = 1.35;


interface Placed extends MapNode {
  x: number;
  y: number;
  depth: number;
  hasKids: boolean;
  open: boolean;
}

export default function SystemPage() {
  const [data, setData] = useState<SystemPayload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [sel, setSel] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 24, y: 12 });
  const [file, setFile] = useState<{ path: string; text: string } | null>(null);
  const drag = useRef<{
    x: number;
    y: number;
    px: number;
    py: number;
    /** user units per CSS pixel, measured at grab time */
    u: number;
  } | null>(null);

  useEffect(() => {
    getJSON<SystemPayload>("/api/system")
      .then((d) => {
        setData(d);
        // Open the root and every area; leave the deeper branches folded so
        // the first look is the shape rather than the inventory.
        const o: Record<string, boolean> = {};
        for (const n of d.nodes) if (n.kind === "root" || n.kind === "group") o[n.id] = true;
        setOpen(o);
        setSel("atlas");
      })
      .catch((e) => setErr(e instanceof Error ? e.message : "could not load"));
  }, []);

  const kids = useMemo(() => {
    const m: Record<string, MapNode[]> = {};
    for (const n of data?.nodes ?? []) {
      const k = n.parent ?? "__root";
      (m[k] = m[k] ?? []).push(n);
    }
    return m;
  }, [data]);

  const placed = useMemo<Placed[]>(() => {
    if (!data) return [];
    const out: Placed[] = [];
    let slot = 0;
    const walk = (node: MapNode, depth: number): number => {
      const children = kids[node.id] ?? [];
      const hasKids = children.length > 0;
      const isOpen = hasKids && open[node.id] === true;
      const rec: Placed = {
        ...node,
        x: depth * COL_W,
        y: 0,
        depth,
        hasKids,
        open: isOpen,
      };
      out.push(rec);
      if (!isOpen) {
        rec.y = slot * ROW_H;
        slot++;
        return rec.y;
      }
      const ys = children.map((c) => walk(c, depth + 1));
      const first = ys[0] ?? 0;
      const last = ys[ys.length - 1] ?? first;
      rec.y = (first + last) / 2;
      return rec.y;
    };
    const roots = kids["__root"] ?? [];
    for (const r of roots) walk(r, 0);
    return out;
  }, [data, kids, open]);

  const byId = useMemo(() => {
    const m: Record<string, Placed> = {};
    for (const p of placed) m[p.id] = p;
    return m;
  }, [placed]);

  const width = useMemo(
    () => Math.max(...placed.map((p) => p.x + BOX_W), 400) + 60,
    [placed]
  );
  const height = useMemo(
    () => Math.max(...placed.map((p) => p.y), 200) + BOX_H + 60,
    [placed]
  );

  const match = (n: MapNode) =>
    q.trim().length > 1 &&
    (n.label + " " + n.detail + " " + (n.files ?? []).join(" ") + " " + (n.facts ?? []).join(" "))
      .toLowerCase()
      .includes(q.trim().toLowerCase());

  const selected = data?.nodes.find((n) => n.id === sel) ?? null;
  const liveFor = (n: MapNode | null) =>
    n?.live ? (data?.live?.[n.live] as string | undefined) : undefined;
  const balanceFor = (n: MapNode | null) =>
    n?.balance ? (data?.live?.[n.balance] as string | undefined) : undefined;
  const priceFor = (n: MapNode | null) =>
    n?.priceKey ? data?.pricing?.tokens?.[n.priceKey] : undefined;
  const envSet = (k: string) => Boolean(data?.env?.find((e) => e.key === k)?.present);

  /** "$5.00 in / $25.00 out per 1M tokens", or an honest blank. */
  function tokenLine(p: TokenPrice | undefined): string {
    if (!p) return "";
    if (p.input == null || p.output == null)
      return "Not published for this model version.";
    if (p.input === 0 && p.output === 0) return "Free — it runs in-process.";
    const f = (n: number) => "$" + (n < 0.1 ? n.toFixed(3) : n.toFixed(2));
    return (
      f(p.input) +
      " in / " +
      f(p.output) +
      " out per 1M tokens" +
      (p.cached != null ? " · " + f(p.cached) + " cached in" : "")
    );
  }

  /**
   * a.26: the files a box is made of are now readable from the box. It goes
   * through the same /api/admin/git bridge ATLAS uses to edit herself, so what
   * is shown is the file on main - not a copy that can drift.
   */
  async function openFile(path: string) {
    setFile({ path, text: "" });
    try {
      const r = await fetch("/api/admin/git", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "read", path }),
      });
      const j = (await r.json()) as { content?: string; error?: string };
      setFile({ path, text: j.content ?? j.error ?? "unreadable" });
    } catch {
      setFile({ path, text: "could not reach the repository" });
    }
  }

  function toggle(id: string) {
    setOpen((o) => ({ ...o, [id]: !o[id] }));
  }
  function expandAll() {
    const o: Record<string, boolean> = {};
    for (const n of data?.nodes ?? []) o[n.id] = true;
    setOpen(o);
  }
  function collapseAll() {
    const o: Record<string, boolean> = {};
    for (const n of data?.nodes ?? []) o[n.id] = n.kind === "root";
    setOpen(o);
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        <SubNav />
        <PageHeader
          title="System"
          sub="Everything ATLAS is made of, and how the pieces reach each other."
          actions={
            <div className="flex items-center gap-2">
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Find a part…"
                className="w-40 rounded-xl border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs text-zinc-100 outline-none transition placeholder:text-zinc-600 focus:border-emerald-500/60 sm:w-52"
              />
              <button onClick={expandAll} className="rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-zinc-400 transition hover:border-white/25 hover:text-zinc-100">
                Expand all
              </button>
              <button onClick={collapseAll} className="rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-zinc-400 transition hover:border-white/25 hover:text-zinc-100">
                Collapse
              </button>
            </div>
          }
        />

        {err && (
          <p className="rounded-xl border border-rose-500/25 bg-rose-500/[0.07] px-4 py-3 text-sm text-rose-200">
            The map could not load: {err}
          </p>
        )}

        <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
          {/* ── the tree ── */}
          <div className="glass relative overflow-hidden rounded-2xl">
            <div className="absolute right-3 top-3 z-10 flex items-center gap-1 rounded-xl border border-white/10 bg-black/50 p-1 backdrop-blur">
              <button onClick={() => setZoom((z) => Math.max(0.35, z - 0.15))} className="h-7 w-7 rounded-lg text-sm text-zinc-300 transition hover:bg-white/10" aria-label="Zoom out">
                −
              </button>
              <span className="w-10 text-center text-[11px] tabular-nums text-zinc-500">
                {Math.round(zoom * 100)}%
              </span>
              <button onClick={() => setZoom((z) => Math.min(2, z + 0.15))} className="h-7 w-7 rounded-lg text-sm text-zinc-300 transition hover:bg-white/10" aria-label="Zoom in">
                +
              </button>
              <button
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 24, y: 12 });
                }}
                className="ml-1 rounded-lg px-2 py-1 text-[11px] text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100"
              >
                Reset
              </button>
            </div>

            <div
              // The map paints its own dark ground in BOTH themes, which is
              // deliberate rather than an oversight in the light rebuild.
              // Every colour in mapkinds.ts — twelve fills, twelve strokes,
              // twelve label colours — was measured against MAP_BACKGROUND,
              // and contrast.test.ts still asserts those numbers. Until this
              // moment nothing actually PAINTED that background; the map
              // inherited the page, which was dark, and the test's premise
              // was true by luck. On a light page the luck runs out and every
              // one of those measurements is against a ground that is not
              // there. A dense technical diagram on its own dark canvas is
              // also simply how such a thing reads best, like a code block.
              className="map-canvas h-[68vh] min-h-[420px] w-full cursor-grab touch-pan-y active:cursor-grabbing"
              onPointerDown={(e) => {
                // a.26: a drag used to move the map by the raw pixel delta, but
                // the SVG is drawn in its own units and squeezed into this box,
                // so one unit was well under one pixel and the Owner had to haul the
                // mouse across the desk to cross the diagram. Measure the box
                // once per grab and convert: the map now tracks the hand.
                const r = e.currentTarget.getBoundingClientRect();
                const fit = Math.min(r.width / width, r.height / height) || 1;
                drag.current = {
                  x: e.clientX,
                  y: e.clientY,
                  px: pan.x,
                  py: pan.y,
                  u: 1 / fit,
                };
                (e.target as Element).setPointerCapture?.(e.pointerId);
              }}
              onPointerMove={(e) => {
                const d = drag.current;
                if (!d) return;
                // PAN_GAIN is the deliberate extra on top of 1:1 - a shade
                // quicker than the hand, which reads as responsive rather
                // than as slipping.
                const g = (d.u * PAN_GAIN) / zoom;
                setPan({
                  x: d.px + (e.clientX - d.x) * g,
                  y: d.py + (e.clientY - d.y) * g,
                });
              }}
              onPointerUp={() => {
                drag.current = null;
              }}
              onPointerLeave={() => {
                drag.current = null;
              }}
            >
              <svg
                className="h-full w-full select-none"
                viewBox={"0 0 " + width + " " + height}
                preserveAspectRatio="xMinYMin meet"
              >
                <g transform={"scale(" + zoom + ") translate(" + pan.x + " " + pan.y + ")"}>
                  {/* parent -> child */}
                  {placed.map((p) => {
                    if (!p.parent) return null;
                    const par = byId[p.parent];
                    if (!par || !par.open) return null;
                    const x1 = par.x + BOX_W;
                    const y1 = par.y + BOX_H / 2;
                    const x2 = p.x;
                    const y2 = p.y + BOX_H / 2;
                    const mid = (x1 + x2) / 2;
                    return (
                      <path
                        key={"e-" + p.id}
                        d={"M " + x1 + " " + y1 + " C " + mid + " " + y1 + ", " + mid + " " + y2 + ", " + x2 + " " + y2}
                        fill="none"
                        stroke="#3f3f46"
                        strokeWidth={1.2}
                      />
                    );
                  })}

                  {/* the relationships that break the tree */}
                  {(data?.links ?? []).map((l, i) => {
                    const a = byId[l.from];
                    const b = byId[l.to];
                    if (!a || !b) return null;
                    const x1 = a.x + BOX_W / 2;
                    const y1 = a.y + (b.y > a.y ? BOX_H : 0);
                    const x2 = b.x + BOX_W / 2;
                    const y2 = b.y + (b.y > a.y ? 0 : BOX_H);
                    const dx = Math.min(120, Math.abs(y2 - y1) / 2 + 30);
                    return (
                      <path
                        key={"l-" + i}
                        d={"M " + x1 + " " + y1 + " C " + (x1 - dx) + " " + ((y1 + y2) / 2) + ", " + (x2 - dx) + " " + ((y1 + y2) / 2) + ", " + x2 + " " + y2}
                        fill="none"
                        stroke="#34d399"
                        strokeOpacity={0.28}
                        strokeWidth={1}
                        strokeDasharray="4 4"
                      />
                    );
                  })}

                  {/* the boxes */}
                  {placed.map((p) => {
                    const k = KIND[p.kind];
                    const isSel = p.id === sel;
                    const hit = match(p);
                    return (
                      <g
                        key={p.id}
                        transform={"translate(" + p.x + " " + p.y + ")"}
                        style={{ cursor: "pointer" }}
                        onClick={() => setSel(p.id)}
                        onDoubleClick={() => p.hasKids && toggle(p.id)}
                      >
                {/* a.60 (E4): names the node AND its kind, so a screen
                    reader and a hover both say what the colour was the only
                    way to know. */}
                <title>{p.label + " — " + k.word}</title>
                        <rect
                          width={BOX_W}
                          height={BOX_H}
                          rx={9}
                          fill={k.fill}
                          stroke={isSel ? "#ffffff" : hit ? "#fbbf24" : k.stroke}
                          strokeWidth={isSel || hit ? 1.8 : 1}
                          opacity={q.trim().length > 1 && !hit ? 0.35 : 1}
                        />
                {/* a.60 (E4): the accent bar was a solid block of the kind
                    colour and nothing else, so kind was readable only by
                    hue. Same bar, now segmented per kind - see mapkinds.ts. */}
                <line
                  x1={2}
                  y1={2}
                  x2={2}
                  y2={BOX_H - 2}
                  stroke={k.stroke}
                  strokeWidth={3.5}
                  strokeDasharray={k.pattern || undefined}
                />
                        <text
                          x={13}
                          y={BOX_H / 2 + 4}
                          fill={k.text}
                          fontSize={12.5}
                          fontWeight={p.kind === "root" || p.kind === "group" ? 600 : 400}
                        >
                          {p.label.length > 22 ? p.label.slice(0, 21) + "…" : p.label}
                        </text>
                        {p.hasKids && (
                          <g
                            onClick={(e) => {
                              e.stopPropagation();
                              toggle(p.id);
                            }}
                          >
                            <circle cx={BOX_W - 14} cy={BOX_H / 2} r={8} fill="#000000" fillOpacity={0.45} stroke={k.stroke} strokeOpacity={0.5} />
                            <text x={BOX_W - 14} y={BOX_H / 2 + 4} fill={k.text} fontSize={11} textAnchor="middle">
                              {p.open ? "−" : "+"}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  })}
                </g>
              </svg>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/[0.06] px-4 py-2.5">
              {(Object.keys(KIND) as NodeKind[])
                .filter((k) => k !== "root")
                .map((k) => (
                  <span key={k} className="flex items-center gap-1.5 text-[10px] text-zinc-500">
            <svg width="7" height="16" aria-hidden="true" className="shrink-0">
              <line
                x1={3.5}
                y1={0}
                x2={3.5}
                y2={16}
                stroke={KIND[k].stroke}
                strokeWidth={3.5}
                strokeDasharray={KIND[k].pattern || undefined}
              />
            </svg>
                    {KIND[k].word}
                  </span>
                ))}
              <span className="ml-auto text-[10px] text-zinc-600">
                drag to pan · + to open a branch · dashed lines are cross-links
              </span>
            </div>
          </div>

          {/* ── the detail panel ── */}
          <div className="glass rounded-2xl p-5">
            {selected ? (
              <>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <SectionLabel>{KIND[selected.kind].word}</SectionLabel>
                    <h2 className="mt-1.5 text-lg font-semibold text-zinc-100">{selected.label}</h2>
                  </div>
                  <span
                    className="mt-1 h-3 w-3 shrink-0 rounded-sm"
                    style={{ background: KIND[selected.kind].stroke }}
                  />
                </div>
                <p className="mt-3 text-sm leading-relaxed text-zinc-400">{selected.detail}</p>

                {liveFor(selected) && (
                  <div className="mt-4">
                    <SectionLabel>right now</SectionLabel>
                    <p className="mt-1.5 rounded-lg border border-emerald-400/20 bg-emerald-500/[0.06] px-3 py-2 text-xs text-emerald-200/90">
                      {String(liveFor(selected))}
                    </p>
                  </div>
                )}

                {balanceFor(selected) && (
                  <div className="mt-4">
                    <SectionLabel>balance</SectionLabel>
                    <p className="mt-1.5 text-sm text-zinc-300">{String(balanceFor(selected))}</p>
                  </div>
                )}

                {priceFor(selected) && (
                  <div className="mt-4">
                    <SectionLabel>what a token costs</SectionLabel>
                    <p className="mt-1.5 text-sm text-zinc-200">{tokenLine(priceFor(selected))}</p>
                    <p className="mt-1 text-[11px] text-zinc-600">
                      {priceFor(selected)?.model}
                      {priceFor(selected)?.exact ? " · exact rate" : " · published family rate"} ·{" "}
                      {priceFor(selected)?.source} · read {data?.pricing?.checkedOn}
                    </p>
                    {priceFor(selected)?.note && (
                      <p className="mt-1.5 text-xs leading-relaxed text-zinc-500">
                        {priceFor(selected)?.note}
                      </p>
                    )}
                  </div>
                )}

                {selected.cost && !selected.pricing && (
                  <div className="mt-4">
                    <SectionLabel>cost</SectionLabel>
                    <p className="mt-1.5 text-sm text-zinc-300">{selected.cost}</p>
                  </div>
                )}

                {(selected.pricing ?? []).length > 0 && (
                  <div className="mt-4">
                    <SectionLabel>what it costs</SectionLabel>
                    <ul className="mt-1.5 space-y-1">
                      {(selected.pricing ?? []).map((c) => (
                        <li key={c} className="text-xs leading-relaxed text-zinc-400">
                          {c}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {(selected.facts ?? []).length > 0 && (
                  <div className="mt-4">
                    <SectionLabel>built on</SectionLabel>
                    <ul className="mt-1.5 space-y-1.5">
                      {(selected.facts ?? []).map((f) => (
                        <li key={f} className="flex gap-2 text-xs leading-relaxed text-zinc-400">
                          <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-zinc-600" />
                          <span>{f}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {(selected.files ?? []).length > 0 && (
                  <div className="mt-4">
                    <SectionLabel>made of — click to read it</SectionLabel>
                    <ul className="mt-1.5 space-y-1">
                      {(selected.files ?? []).map((f) => (
                        <li key={f}>
                          <button
                            onClick={() => openFile(f)}
                            title={"Read " + f}
                            className="block w-full truncate text-left font-mono text-[11px] text-zinc-500 underline decoration-white/10 underline-offset-4 transition hover:text-emerald-300 hover:decoration-emerald-400/40"
                          >
                            {f}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {(selected.routes ?? []).length > 0 && (
                  <div className="mt-4">
                    <SectionLabel>speaks to</SectionLabel>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {(selected.routes ?? []).map((r) => (
                        <span
                          key={r}
                          className="rounded-md border border-white/[0.07] bg-white/[0.02] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
                        >
                          {r}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {(selected.env ?? []).length > 0 && (
                  <div className="mt-4">
                    <SectionLabel>needs</SectionLabel>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {(selected.env ?? []).map((k) => (
                        <span
                          key={k}
                          className={
                            "rounded-md border px-1.5 py-0.5 font-mono text-[10px] " +
                            (envSet(k)
                              ? "border-emerald-400/20 bg-emerald-500/[0.06] text-emerald-200/80"
                              : "border-white/[0.07] bg-white/[0.02] text-zinc-500")
                          }
                          title={envSet(k) ? "set" : "not set"}
                        >
                          {k}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {selected.external && (
                  <a
                    href={selected.external}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-4 inline-flex items-center gap-1.5 text-xs text-zinc-500 transition hover:text-emerald-300"
                  >
                    Open the console <IconArrowUpRight className="h-3.5 w-3.5" />
                  </a>
                )}

                {(kids[selected.id] ?? []).length > 0 && (
                  <div className="mt-5 border-t border-white/[0.06] pt-4">
                    <SectionLabel>made up of</SectionLabel>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {(kids[selected.id] ?? []).map((k) => (
                        <button
                          key={k.id}
                          onClick={() => {
                            setOpen((o) => ({ ...o, [selected.id]: true }));
                            setSel(k.id);
                          }}
                          className="rounded-lg border border-white/10 px-2 py-1 text-[11px] text-zinc-400 transition hover:border-white/25 hover:text-zinc-100"
                        >
                          {k.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {(data?.links ?? []).some((l) => l.from === selected.id || l.to === selected.id) && (
                  <div className="mt-5 border-t border-white/[0.06] pt-4">
                    <SectionLabel>reaches</SectionLabel>
                    <ul className="mt-2 space-y-1.5">
                      {(data?.links ?? [])
                        .filter((l) => l.from === selected.id || l.to === selected.id)
                        .map((l, i) => {
                          const otherId = l.from === selected.id ? l.to : l.from;
                          const other = data?.nodes.find((n) => n.id === otherId);
                          return (
                            <li key={i} className="text-xs text-zinc-500">
                              <button onClick={() => setSel(otherId)} className="text-zinc-300 underline underline-offset-2 transition hover:text-emerald-300">
                                {other?.label ?? otherId}
                              </button>
                              {l.label ? " — " + l.label : ""}
                            </li>
                          );
                        })}
                    </ul>
                  </div>
                )}
              </>
            ) : (
              <p className="text-sm text-zinc-500">Loading the map…</p>
            )}
          </div>
        </div>

        {/* ── Dave: the fast everyday self-check ── */}
        <div className="glass mt-4 rounded-2xl p-6">
          <DaveCheck />
        </div>

        {/* ── the deep check, right next to the thing it checks ── */}
        <div className="glass mt-4 rounded-2xl p-6">
          <DeepCheck />
        </div>

      {/* ── what every platform costs, and where the balance stands ── */}
      <div className="glass mt-4 rounded-2xl p-6">
        <div className="flex items-center justify-between gap-3">
          <SectionLabel>Platforms, prices and balances</SectionLabel>
          <span className="text-[11px] text-zinc-600">
            list prices read {data?.pricing?.checkedOn ?? "—"} · not live
          </span>
        </div>
        <div className="mt-3 grid gap-2 lg:grid-cols-2">
          {(data?.pricing?.platforms ?? []).map((p) => (
            <div
              key={p.id}
              className="rounded-xl border border-white/[0.05] bg-white/[0.02] p-3"
            >
              <div className="flex items-baseline justify-between gap-3">
                <a
                  href={p.console}
                  target="_blank"
                  rel="noreferrer"
                  className="truncate text-sm text-zinc-200 transition hover:text-emerald-300"
                >
                  {p.name}
                </a>
                <span className="shrink-0 text-xs text-zinc-400">{p.price}</span>
              </div>
              <p className="mt-1.5 text-[11px] text-emerald-200/80">
                {String(data?.live?.["bal." + p.id] ?? p.balance)}
              </p>
              <ul className="mt-2 space-y-0.5">
                {p.limits.map((l) => (
                  <li key={l} className="text-[11px] leading-relaxed text-zinc-500">
                    {l}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(data?.pricing?.tokens ?? {}).map(([id, p]) => (
            <div
              key={id}
              className="rounded-xl border border-white/[0.05] bg-white/[0.02] px-3 py-2"
            >
              <p className="truncate font-mono text-[11px] text-zinc-300">{p.model}</p>
              <p className="mt-0.5 text-[11px] text-zinc-500">{tokenLine(p)}</p>
              <p className="mt-0.5 text-[11px] text-zinc-600">
                {String(data?.live?.["bal." + id] ?? "")}
              </p>
            </div>
          ))}
        </div>
      </div>

        {/* ── the environment: names only, never values ── */}
        <div className="glass mt-4 rounded-2xl p-6">
          <div className="flex items-center justify-between">
            <SectionLabel>Environment</SectionLabel>
            <span className="text-[11px] text-zinc-600">names only — no value is ever read</span>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {(data?.env ?? []).map((e) => (
              <div key={e.key} className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.05] bg-white/[0.02] px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate font-mono text-[11px] text-zinc-300">{e.key}</p>
                  <p className="truncate text-[11px] text-zinc-600">{e.what}</p>
                </div>
                <StatusPill tone={e.present ? "green" : e.critical ? "amber" : "zinc"}>
                  {e.present ? "set" : e.critical ? "MISSING" : "not set"}
                </StatusPill>
              </div>
            ))}
          </div>
          {data && (
            <p className="mt-4 text-[11px] text-zinc-600">
              Map generated {new Date(data.generatedAt).toLocaleString()} ·{" "}
              {String(data.live.version ?? "")} · {String(data.live.repo ?? "")}
            </p>
          )}
        </div>
      </div>

      {/* ── the source of any box, read live from main ── */}
      {file && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setFile(null)}
        >
          <div
            className="glass flex max-h-[85vh] w-full max-w-4xl flex-col rounded-2xl p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3">
              <p className="truncate font-mono text-xs text-zinc-200">{file.path}</p>
              <button
                onClick={() => setFile(null)}
                className="shrink-0 rounded-lg border border-white/10 px-2 py-1 text-[11px] text-zinc-400 transition hover:border-white/25 hover:text-zinc-100"
              >
                Close
              </button>
            </div>
            <pre className="mt-3 flex-1 overflow-auto whitespace-pre rounded-xl border border-white/[0.06] bg-black/40 p-4 font-mono text-[11px] leading-relaxed text-zinc-300">
              {file.text || "Reading…"}
            </pre>
            <p className="mt-2 text-[11px] text-zinc-600">
              Read live from main — this is the file as deployed, not a copy of it.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
