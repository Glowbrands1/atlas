"use client";

import { useEffect, useMemo, useState } from "react";
import SubNav from "@/components/subnav";
import {
  BarRow,
  Card,
  EmptyState,
  ImportanceDots,
  PageHeader,
  cn,
  inputBase,
  timeAgo,
  getJSON,
} from "@/components/ui";
import { IconBrain } from "@/components/icons";
import type { MemoryItem as Memory } from "@/lib/types";

interface Counts {
  category: string;
  n: number;
}

export default function MemoryPage() {
  const [q, setQ] = useState("");
  // a.86: the search palette lands here as /memory?q=… Read after mount so
  // the server render and the first client render agree (no hydration
  // mismatch on the input's value).
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("q");
    if (fromUrl) setQ(fromUrl);
  }, []);
  const [category, setCategory] = useState("");
  const [items, setItems] = useState<Memory[]>([]);
  const [counts, setCounts] = useState<Counts[]>([]);
  const [loading, setLoading] = useState(true);

  // debounce the search
  useEffect(() => {
    const t = setTimeout(() => {
      setLoading(true);
      const params = new URLSearchParams();
      if (q.trim()) params.set("q", q.trim());
      if (category) params.set("category", category);
      getJSON<{ items: Memory[]; counts: Counts[] }>(`/api/memories?${params}`)
        .then((d) => {
          setItems(d.items);
          setCounts(d.counts);
        })
        .catch(() => {})
        .finally(() => setLoading(false));
    }, 250);
    return () => clearTimeout(t);
  }, [q, category]);

  const total = useMemo(() => counts.reduce((a, c) => a + c.n, 0), [counts]);
  const max = useMemo(() => Math.max(1, ...counts.map((c) => c.n)), [counts]);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <SubNav />
        <PageHeader
          title="Memory"
          sub={`${total} active memories — everything ATLAS knows, searchable.`}
        />

        <Card className="animate-in mb-4 p-5">
          <div className="space-y-2">
            {counts.map((c) => (
              <BarRow
                key={c.category}
                label={c.category}
                value={c.n}
                max={max}
                pct={total ? Math.round((c.n / total) * 100) : 0}
              />
            ))}
          </div>
        </Card>

        <div className="animate-in d1 mb-4 flex flex-col gap-2 sm:flex-row">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search memories…"
            className={cn(inputBase, "flex-1")}
          />
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={() => setCategory("")}
              className={cn(
                "rounded-full border px-3 py-1.5 text-xs transition",
                category === ""
                  ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-300"
                  : "border-zinc-800 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300"
              )}
            >
              all
            </button>
            {counts.map((c) => (
              <button
                key={c.category}
                onClick={() =>
                  setCategory(category === c.category ? "" : c.category)
                }
                className={cn(
                  "rounded-full border px-3 py-1.5 text-xs transition",
                  category === c.category
                    ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-300"
                    : "border-zinc-800 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300"
                )}
              >
                {c.category}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="space-y-2">
            {[...Array(5)].map((_, i) => (
              <div key={i} className="shimmer h-14 rounded-2xl" />
            ))}
          </div>
        ) : items.length ? (
          <ul className="flex flex-col gap-2">
            {items.map((m) => (
              <li
                key={m.id}
                className="glass glass-hover rounded-2xl px-4 py-3"
              >
                <p className="text-sm leading-relaxed text-zinc-300">{m.content}</p>
                <div className="mt-1.5 flex items-center gap-3 text-[11px] text-zinc-600">
                  <span className="text-emerald-500/80">{m.category}</span>
                  <ImportanceDots n={m.importance} />
                  <span>via {m.source}</span>
                  <span className="ml-auto">{timeAgo(m.updatedAt)}</span>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <Card className="p-6">
            <EmptyState
              icon={<IconBrain className="h-7 w-7" />}
              title="Nothing matched"
              sub="Try different words — or tell ATLAS something worth remembering."
            />
          </Card>
        )}

        <p className="mt-6 text-center text-[11px] leading-relaxed text-zinc-700">
          To correct or remove something, just tell ATLAS in chat — her nightly
          reflection also merges duplicates on its own.
        </p>
      </div>
    </div>
  );
}
