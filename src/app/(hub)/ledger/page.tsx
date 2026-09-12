"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import SubNav from "@/components/subnav";
import { Markdown } from "@/components/markdown";
import {
  Card,
  EmptyState,
  PageHeader,
  SectionLabel,
  btnPrimary,
  btnGhost,
  cn,
  inputBase,
  timeAgo,
  sendJSON,
} from "@/components/ui";
import { IconArrowUpRight, IconLedger, IconSparkle } from "@/components/icons";

/**
 * a.92 - the Ledger view (build queue item 2B). The Owner types what they half
 * remembers; the view answers "what did I decide about X, and when" with
 * the source. Two gears on one search box: Search is plain FTS over the
 * extracted records, grouped by project with dates and links; Ask ATLAS is
 * chair mode - the council's chair reads every matching record and tells
 * the story (decided X on the 20th, reversed on the 22nd because Y), with
 * numbered citations back to the records it read.
 *
 * Sources open where they live: council entries at /learning, files and
 * Project-doc mirrors on the PC through the helper (a file:// href is a
 * dead click from an https page - the "Open on PC" button is the honest
 * version of that link).
 */

interface Hit {
  id: number;
  project: string;
  kind: string;
  date: string | null;
  statement: string;
  quote: string;
  link: string;
  source: string;
}

interface LedgerStatus {
  sources: { origin: string; count: number; indexed: number; errors: number }[];
  entries: { project: string; count: number }[];
  total: number;
  lastIndexedAt: string | null;
}

const KIND_LOOK: Record<string, string> = {
  decision: "bg-emerald-500/15 text-emerald-300",
  reversal: "bg-amber-500/15 text-amber-300",
  open: "bg-rose-500/15 text-rose-300",
  statement: "bg-zinc-500/15 text-zinc-400",
};

function api<T>(body: Record<string, unknown>): Promise<T> {
  return sendJSON("/api/admin/ledger", body).then((r) =>
    r.ok ? (r.json() as Promise<T>) : Promise.reject(new Error(`${r.status}`))
  );
}

function HitRow({ hit, onOpened }: { hit: Hit; onOpened: (msg: string) => void }) {
  return (
    <li className="border-t border-white/[0.05] py-3 first:border-t-0">
      <HitBody hit={hit} onOpened={onOpened} />
    </li>
  );
}

export default function LedgerPage() {
  const [status, setStatus] = useState<LedgerStatus | null>(null);
  const [q, setQ] = useState("");
  const [project, setProject] = useState<string | null>(null);
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [busy, setBusy] = useState<"search" | "ask" | null>(null);
  const [chair, setChair] = useState<{ answer: string; model: string; hits: Hit[] } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    api<LedgerStatus>({ op: "status" }).then(setStatus).catch(() => {});
  }, []);

  const flash = useCallback((msg: string) => {
    setNote(msg);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(null), 4000);
  }, []);

  async function search() {
    const query = q.trim();
    if (!query || busy) return;
    setBusy("search");
    setChair(null);
    try {
      const r = await api<{ hits: Hit[] }>({
        op: "search",
        q: query,
        limit: 50,
        ...(project ? { project } : {}),
      });
      setHits(r.hits);
    } catch {
      flash("Search failed — try again.");
    } finally {
      setBusy(null);
    }
  }

  async function ask() {
    const query = q.trim();
    if (!query || busy) return;
    setBusy("ask");
    try {
      const r = await api<{ answer?: string; model?: string; hits?: Hit[]; error?: string }>({
        op: "ask",
        q: query,
        ...(project ? { project } : {}),
      });
      if (r.answer && r.hits) {
        setChair({ answer: r.answer, model: r.model ?? "", hits: r.hits });
        setHits(r.hits);
      } else {
        setChair(null);
        setHits([]);
        flash(r.error === "no matching records" ? "No records match that." : r.error ?? "The chair couldn't answer.");
      }
    } catch {
      flash("The chair couldn't answer — try again.");
    } finally {
      setBusy(null);
    }
  }

  const projects = status?.entries.map((e) => e.project) ?? [];
  const grouped = new Map<string, Hit[]>();
  for (const h of hits ?? []) {
    const list = grouped.get(h.project) ?? [];
    list.push(h);
    grouped.set(h.project, list);
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <SubNav group="work" />
        <PageHeader
          title="Ledger"
          sub="What you decided, and when — every answer with its source."
        />

        {/* the one search box, two gears */}
        <Card className="animate-in p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              search();
            }}
            className="flex flex-col gap-2 sm:flex-row"
          >
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder='Try "roster view spillage" or "what did I decide about backups"'
              aria-label="Search the ledger"
              className={cn(inputBase, "flex-1")}
            />
            <div className="flex gap-2">
              <button type="submit" disabled={!q.trim() || busy !== null} className={btnGhost}>
                {busy === "search" ? "Searching…" : "Search"}
              </button>
              <button
                type="button"
                onClick={ask}
                disabled={!q.trim() || busy !== null}
                className={btnPrimary}
                title="The council's chair reads every matching record and answers"
              >
                <IconSparkle className="h-4 w-4" />
                {busy === "ask" ? "Reading…" : "Ask ATLAS"}
              </button>
            </div>
          </form>
          {projects.length > 1 && (
            <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter by project">
              {[null, ...projects].map((p) => (
                <button
                  key={p ?? "all"}
                  onClick={() => setProject(p)}
                  className={cn(
                    "min-h-8 rounded-full px-3 py-1 text-xs font-medium transition",
                    project === p
                      ? "bg-indigo-500/20 text-indigo-200"
                      : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
                  )}
                >
                  {p ?? "All projects"}
                </button>
              ))}
            </div>
          )}
        </Card>

        {note && (
          <p className="animate-in mt-3 text-xs text-amber-300" role="status">
            {note}
          </p>
        )}

        {/* chair's answer */}
        {chair && (
          <Card className="pop-in mt-4 border-indigo-500/20 p-5">
            <div className="flex items-center justify-between">
              <SectionLabel>The chair&apos;s answer</SectionLabel>
              <span className="text-[10px] text-zinc-600">
                {chair.hits.length} records read{chair.model ? ` · ${chair.model}` : ""}
              </span>
            </div>
            <div className="mt-3 text-sm leading-relaxed text-zinc-200">
              <Markdown text={chair.answer} />
            </div>
            <p className="mt-3 text-[11px] text-zinc-600">
              [n] cites the records below, in order.
            </p>
          </Card>
        )}

        {/* results, grouped by project, dated */}
        {hits !== null && (
          <div className="mt-4 flex flex-col gap-4">
            {hits.length === 0 && !chair && (
              <Card className="p-6">
                <EmptyState
                  icon={<IconLedger className="h-6 w-6" />}
                  title="Nothing matches"
                  sub="Fewer or different words often help — or press Ask ATLAS and let the chair look sideways."
                />
              </Card>
            )}
            {[...grouped.entries()].map(([proj, list]) => (
              <Card key={proj} className="animate-in p-5">
                <div className="flex items-baseline justify-between">
                  <SectionLabel>{proj}</SectionLabel>
                  <span className="text-xs tabular-nums text-zinc-500">
                    {list.length} record{list.length === 1 ? "" : "s"}
                  </span>
                </div>
                <ul className="mt-2">
                  {chair
                    ? list.map((h) => (
                        <li key={h.id} className="flex gap-2 border-t border-white/[0.05] py-3 first:border-t-0">
                          <span className="mt-0.5 shrink-0 text-[11px] tabular-nums text-indigo-300">
                            [{(chair.hits.findIndex((c) => c.id === h.id) + 1) || "·"}]
                          </span>
                          <div className="min-w-0 flex-1">
                            <HitBody hit={h} onOpened={flash} />
                          </div>
                        </li>
                      ))
                    : list.map((h) => <HitRow key={h.id} hit={h} onOpened={flash} />)}
                </ul>
              </Card>
            ))}
          </div>
        )}

        {/* first visit: what the ledger knows */}
        {hits === null && (
          <Card className="animate-in d1 mt-4 p-5">
            {status ? (
              <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 text-sm text-zinc-400">
                <span>
                  <span className="tabular-nums text-zinc-100">{status.total}</span> decisions and
                  statements
                </span>
                {status.entries.map((e) => (
                  <span key={e.project} className="text-xs text-zinc-500">
                    {e.project} <span className="tabular-nums">{e.count}</span>
                  </span>
                ))}
                {status.lastIndexedAt && (
                  <span className="text-xs text-zinc-600">
                    indexed {timeAgo(status.lastIndexedAt)}
                  </span>
                )}
              </div>
            ) : (
              <div className="shimmer h-6 rounded" />
            )}
            <p className="mt-3 text-xs leading-relaxed text-zinc-500">
              The Ledger reads your handoffs, project ledgers, changelogs and council sessions —
              re-indexed nightly. Search finds the records; Ask ATLAS has the chair read every match
              and tell you what was decided, when, and what changed since.
            </p>
          </Card>
        )}
      </div>
    </div>
  );
}

/** The body of a hit row, shared between plain and chair-numbered lists. */
function HitBody({ hit, onOpened }: { hit: Hit; onOpened: (msg: string) => void }) {
  const [opening, setOpening] = useState(false);
  const council = hit.link.startsWith("/learning");
  async function openOnPc() {
    if (opening) return;
    setOpening(true);
    try {
      const r = await api<{ ok: boolean; error?: string }>({ op: "open", id: hit.id });
      onOpened(r.ok ? `Opened ${hit.source} on the PC.` : r.error ?? "Couldn't open that.");
    } catch {
      onOpened("Couldn't open that.");
    } finally {
      setOpening(false);
    }
  }
  return (
    <>
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold",
            KIND_LOOK[hit.kind] ?? KIND_LOOK.statement
          )}
        >
          {hit.kind}
        </span>
        <span className="text-xs tabular-nums text-zinc-500">{hit.date ?? "undated"}</span>
      </div>
      <p className="mt-1 text-sm leading-relaxed text-zinc-200">{hit.statement}</p>
      {hit.quote && (
        <p className="mt-1.5 border-l-2 border-white/[0.08] pl-3 text-xs italic leading-relaxed text-zinc-500">
          “{hit.quote}”
        </p>
      )}
      <div className="mt-1.5 flex items-center gap-3 text-[11px] text-zinc-600">
        <span className="truncate">{hit.source}</span>
        {council ? (
          <Link
            href={hit.link}
            className="flex shrink-0 items-center gap-1 text-zinc-500 transition hover:text-indigo-300"
          >
            <IconArrowUpRight className="h-3 w-3" /> Council
          </Link>
        ) : (
          <button
            onClick={openOnPc}
            disabled={opening}
            className="flex shrink-0 items-center gap-1 text-zinc-500 transition hover:text-indigo-300 disabled:opacity-50"
          >
            <IconArrowUpRight className="h-3 w-3" />
            {opening ? "Opening…" : "Open on PC"}
          </button>
        )}
      </div>
    </>
  );
}
