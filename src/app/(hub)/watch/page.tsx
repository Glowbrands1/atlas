"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Card,
  EmptyState,
  PageHeader,
  SectionLabel,
  cn,
  sendJSON,
  timeAgo,
} from "@/components/ui";
import SubNav from "@/components/subnav";
import { IconArrowUpRight, IconCheck, IconEye, IconPlus } from "@/components/icons";

/**
 * a.99 - the Watch view (build queue item 3B). The latest digest - five
 * things worth stealing, each with its picture, its link, and the one line
 * on where it would land (ATLAS itself) -
 * plus the archive, and a save-to-swipe-file button on every pick. The
 * digest itself is written weekly by the council (reflect, due-gated) and
 * emailed to the Owner; this page is where it lives afterwards.
 */

interface Pick {
  itemId: number;
  title: string;
  url: string;
  image: string | null;
  source: string;
  category: string;
  why: string;
  apply: string;
}

interface Digest {
  id: number;
  weekOf: string;
  title: string;
  intro: string;
  picks: Pick[];
  model: string | null;
  createdAt: string;
  emailedAt: string | null;
  emailStatus: string | null;
}

interface Item {
  id: number;
  source: string;
  title: string;
  url: string;
  image: string | null;
  notable: string;
  saved: boolean;
}

function api<T>(body: Record<string, unknown>): Promise<T> {
  return sendJSON("/api/admin/watch", body).then((r) =>
    r.ok ? (r.json() as Promise<T>) : Promise.reject(new Error(`${r.status}`))
  );
}

export default function WatchPage() {
  const [digests, setDigests] = useState<Digest[] | null>(null);
  const [showing, setShowing] = useState(0); // index into digests
  const [saved, setSaved] = useState<Set<number>>(new Set());
  const [swipe, setSwipe] = useState<Item[]>([]);
  const [status, setStatus] = useState<{ items: number; lastRunAt: string | null } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flash = useCallback((msg: string) => {
    setNote(msg);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(null), 4000);
  }, []);

  const loadSwipe = useCallback(() => {
    api<{ items: Item[] }>({ op: "items", savedOnly: true, limit: 200 })
      .then((r) => {
        setSwipe(r.items);
        setSaved(new Set(r.items.map((i) => i.id)));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    api<{ digests: Digest[] }>({ op: "digests", limit: 12 })
      .then((r) => setDigests(r.digests))
      .catch(() => setDigests([]));
    api<{ items: number; lastRunAt: string | null }>({ op: "status" })
      .then((r) => setStatus({ items: r.items, lastRunAt: r.lastRunAt }))
      .catch(() => {});
    loadSwipe();
  }, [loadSwipe]);

  async function toggleSave(itemId: number) {
    const to = !saved.has(itemId);
    setSaved((s) => {
      const next = new Set(s);
      if (to) next.add(itemId);
      else next.delete(itemId);
      return next;
    });
    try {
      await api({ op: "save", id: itemId, saved: to });
      flash(to ? "Saved to the swipe file." : "Removed from the swipe file.");
      loadSwipe();
    } catch {
      flash("Couldn't save that — try again.");
      setSaved((s) => {
        const next = new Set(s);
        if (to) next.delete(itemId);
        else next.add(itemId);
        return next;
      });
    }
  }

  const digest = digests?.[showing] ?? null;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <SubNav group="work" />
        <PageHeader
          title="Watch"
          sub="The weekly design digest — five things worth stealing, and where they'd land."
        />

        {note && (
          <p className="animate-in mb-3 text-xs text-amber-300" role="status">
            {note}
          </p>
        )}

        {digests === null && <div className="shimmer h-40 rounded-2xl" />}

        {digests !== null && !digest && (
          <Card className="p-6">
            <EmptyState
              icon={<IconEye className="h-6 w-6" />}
              title="No digest yet"
              sub={
                status?.lastRunAt
                  ? "The collector has run; the first digest lands with the next morning reflection."
                  : "The first weekly collection hasn't run yet — the digest follows it."
              }
            />
          </Card>
        )}

        {digest && (
          <Card className="animate-in p-5 sm:p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <SectionLabel>Week of {digest.weekOf}</SectionLabel>
              <span className="text-[10px] text-zinc-600">
                {digest.emailStatus === "sent"
                  ? `emailed ${digest.emailedAt ? timeAgo(digest.emailedAt) : ""}`
                  : digest.emailStatus
                    ? `email: ${digest.emailStatus}`
                    : ""}
              </span>
            </div>
            <h2 className="mt-1 text-xl font-semibold text-zinc-100">{digest.title}</h2>
            {digest.intro && (
              <p className="mt-2 text-sm leading-relaxed text-zinc-400">{digest.intro}</p>
            )}

            <ol className="mt-5 flex flex-col gap-7">
              {digest.picks.map((p, i) => (
                <li key={p.itemId} className="border-t border-white/[0.05] pt-5 first:border-t-0 first:pt-0">
                  {p.image && (
                    <a href={p.url} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-xl">
                      {/* remote gallery thumbnails: plain img, not next/image */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={p.image}
                        alt={p.title}
                        loading="lazy"
                        className="max-h-80 w-full object-cover transition duration-300 hover:scale-[1.02]"
                      />
                    </a>
                  )}
                  <div className="mt-3 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[11px] text-zinc-500">
                        {i + 1} · {p.source}
                      </p>
                      <a
                        href={p.url}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-0.5 flex items-center gap-1.5 text-base font-medium text-zinc-100 transition hover:text-lime-300"
                      >
                        <span className="truncate">{p.title}</span>
                        <IconArrowUpRight className="h-3.5 w-3.5 shrink-0" />
                      </a>
                    </div>
                    <button
                      onClick={() => toggleSave(p.itemId)}
                      className={cn(
                        "flex min-h-8 shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition",
                        saved.has(p.itemId)
                          ? "bg-lime-500/15 text-lime-300"
                          : "bg-white/[0.04] text-zinc-400 hover:text-zinc-200"
                      )}
                    >
                      {saved.has(p.itemId) ? <IconCheck className="h-3.5 w-3.5" /> : <IconPlus className="h-3.5 w-3.5" />}
                      {saved.has(p.itemId) ? "In swipe file" : "Save"}
                    </button>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed text-zinc-300">{p.why}</p>
                  {p.apply && (
                    <p className="mt-1.5 text-[13px] italic leading-relaxed text-zinc-500">{p.apply}</p>
                  )}
                </li>
              ))}
            </ol>
          </Card>
        )}

        {/* archive */}
        {digests !== null && digests.length > 1 && (
          <Card className="animate-in d1 mt-4 p-5">
            <SectionLabel>Archive</SectionLabel>
            <ul className="mt-2">
              {digests.map((d, i) => (
                <li key={d.id} className="border-t border-white/[0.05] first:border-t-0">
                  <button
                    onClick={() => setShowing(i)}
                    className={cn(
                      "flex w-full items-baseline justify-between gap-3 py-2.5 text-left transition",
                      i === showing ? "text-lime-300" : "text-zinc-300 hover:text-zinc-100"
                    )}
                  >
                    <span className="min-w-0 truncate text-sm">{d.title}</span>
                    <span className="shrink-0 text-xs tabular-nums text-zinc-500">{d.weekOf}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {/* the swipe file */}
        {swipe.length > 0 && (
          <Card className="animate-in d2 mt-4 p-5">
            <SectionLabel>Swipe file</SectionLabel>
            <ul className="mt-2">
              {swipe.map((it) => (
                <li
                  key={it.id}
                  className="flex items-baseline justify-between gap-3 border-t border-white/[0.05] py-2.5 first:border-t-0"
                >
                  <div className="min-w-0">
                    <a
                      href={it.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-sm text-zinc-200 transition hover:text-lime-300"
                    >
                      {it.title}
                    </a>
                    {it.notable && <p className="mt-0.5 truncate text-xs text-zinc-500">{it.notable}</p>}
                  </div>
                  <button
                    onClick={() => toggleSave(it.id)}
                    className="shrink-0 text-xs text-zinc-500 transition hover:text-rose-300"
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {status && (
          <p className="mt-4 text-xs text-zinc-600">
            {status.items} items collected
            {status.lastRunAt ? ` · last pass ${timeAgo(status.lastRunAt)}` : " · no pass yet"} · the
            council writes the digest the morning after each weekly collection.
          </p>
        )}
      </div>
    </div>
  );
}
