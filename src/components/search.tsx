"use client";

import { OWNER_NAME } from "@/lib/owner";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { cn, timeAgo } from "./ui";
import { IconBrain, IconChat, IconMic, IconX, IconSearch } from "./icons";
import { matchPages, type NavEntry } from "@/lib/nav";

/**
 * a.86 - Search everything (the Owner's ask #1).
 *
 * ⌘K / Ctrl-K anywhere, or the magnifier in the rail and the phone's top
 * bar. One box, two lists: messages (with the conversation they live in)
 * and memories. Tap a message to open that conversation at that message;
 * tap a memory to open the Memory page filtered to it.
 *
 * It is a dialog in the WCAG sense: role="dialog", aria-modal, focus lands
 * in the input on open and returns to where it was on close, Escape closes,
 * Tab cycles inside. The results list is a listbox driven by the arrow keys
 * so the whole thing works from a keyboard and reads correctly to a screen
 * reader - the a.54/a.55 lessons applied before shipping instead of after.
 *
 * a.87 - pages too. The sidebar went from eleven entries to seven; the pages
 * that moved under Settings (System, Status, Memory, Automations) match here
 * by name from the first letter, listed before the conversation hits, so a
 * moved page costs ⌘K plus two keys.
 */

interface MsgHit {
  id: number;
  conversationId: number;
  title: string;
  kind: string;
  role: string;
  snippet: string;
  at: string;
}
interface MemHit {
  id: number;
  content: string;
  category: string;
  importance: number;
  at: string;
}
interface Result {
  messages: MsgHit[];
  memories: MemHit[];
}

type Item =
  | { kind: "page"; hit: NavEntry }
  | { kind: "message"; hit: MsgHit }
  | { kind: "memory"; hit: MemHit };

/** Render «highlight» markers from ts_headline as emphasis, safely. */
export function Snippet({ text }: { text: string }) {
  const parts = text.split(/(«[^»]*»)/g).filter(Boolean);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("«") && p.endsWith("»") ? (
          <mark key={i} className="rounded-sm bg-emerald-500/20 px-0.5 text-emerald-200">
            {p.slice(1, -1)}
          </mark>
        ) : (
          <span key={i}>{p}</span>
        )
      )}
    </>
  );
}

export function useSearchShortcut(open: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        open();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
}

export default function SearchPalette({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [res, setRes] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const returnRef = useRef<HTMLElement | null>(null);
  const seq = useRef(0);

  // Focus in on open, back out on close.
  useEffect(() => {
    if (open) {
      returnRef.current = document.activeElement as HTMLElement | null;
      setTimeout(() => inputRef.current?.focus(), 0);
    } else {
      setQ("");
      setRes(null);
      setActive(0);
      returnRef.current?.focus?.();
    }
  }, [open]);

  // Debounced fetch; the latest request wins.
  useEffect(() => {
    if (!open) return;
    const term = q.trim();
    if (term.length < 2) {
      setRes(null);
      return;
    }
    const mine = ++seq.current;
    const t = setTimeout(() => {
      setBusy(true);
      fetch("/api/search?q=" + encodeURIComponent(term))
        .then((r) => (r.ok ? r.json() : null))
        .then((d: Result | null) => {
          if (mine !== seq.current) return;
          setRes(d);
          setActive(0);
        })
        .catch(() => {})
        .finally(() => {
          if (mine === seq.current) setBusy(false);
        });
    }, 180);
    return () => clearTimeout(t);
  }, [q, open]);

  const pages = matchPages(q, 4);
  const items: Item[] = [
    ...pages.map((hit) => ({ kind: "page" as const, hit })),
    ...(res?.messages ?? []).map((hit) => ({ kind: "message" as const, hit })),
    ...(res?.memories ?? []).map((hit) => ({ kind: "memory" as const, hit })),
  ];

  const go = useCallback(
    (it: Item) => {
      onClose();
      if (it.kind === "page") router.push(it.hit.href);
      else if (it.kind === "message")
        router.push(`/?c=${it.hit.conversationId}&m=${it.hit.id}`);
      else router.push(`/memory?q=${encodeURIComponent(q.trim())}`);
    },
    [onClose, router, q]
  );

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60]" onKeyDown={(e) => e.key === "Escape" && (e.preventDefault(), onClose())}>
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search conversations and memories"
        className="pop-in absolute inset-x-3 top-[calc(4rem+env(safe-area-inset-top))] mx-auto max-w-2xl overflow-hidden rounded-2xl border border-white/[0.08] bg-zinc-950/95 shadow-2xl backdrop-blur-2xl lg:top-24"
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(items.length - 1, a + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === "Enter" && items[active]) {
            e.preventDefault();
            go(items[active]);
          } else if (e.key === "Tab") {
            // keep focus inside the dialog: the input is the only control
            e.preventDefault();
            inputRef.current?.focus();
          }
        }}
      >
        <div className="flex items-center gap-3 border-b border-white/[0.06] px-4">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-5 w-5 shrink-0 text-zinc-500" aria-hidden="true">
            <circle cx="11" cy="11" r="6.5" />
            <path d="M16 16l4.5 4.5" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search pages, conversations and memories…"
            aria-label="Search"
            aria-controls="atlas-search-results"
            aria-activedescendant={items[active] ? `atlas-search-${active}` : undefined}
            role="combobox"
            aria-expanded={items.length > 0}
            autoComplete="off"
            className="min-h-12 flex-1 bg-transparent py-3 text-base text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
          />
          <button
            onClick={onClose}
            aria-label="Close search"
            className="flex h-11 w-11 items-center justify-center rounded-lg text-zinc-500 hover:text-zinc-200"
          >
            <IconX className="h-4 w-4" />
          </button>
        </div>
        <div
          id="atlas-search-results"
          role="listbox"
          aria-label="Results"
          className="max-h-[60dvh] overflow-y-auto overscroll-contain"
        >
          {q.trim().length < 2 && items.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-zinc-500">
              Type a word. Every page, every conversation and every memory, newest first.
            </p>
          ) : busy && !res && pages.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-zinc-500">Searching…</p>
          ) : items.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-zinc-500">
              Nothing matches “{q.trim()}”.
            </p>
          ) : (
            <>
              {pages.length > 0 && (
                <p className="px-4 pb-1 pt-3 text-[10px] uppercase tracking-[0.14em] text-zinc-500">
                  Pages
                </p>
              )}
              {items.map((it, i) => {
                const selected = i === active;
                const first = it.kind === "memory" && i === pages.length + (res?.messages.length ?? 0);
                const firstMsg = it.kind === "message" && i === pages.length;
                return (
                  <div key={it.kind + (it.kind === "page" ? it.hit.href : it.hit.id)}>
                    {firstMsg && (
                      <p className="px-4 pb-1 pt-3 text-[10px] uppercase tracking-[0.14em] text-zinc-500">
                        Conversations
                      </p>
                    )}
                    {first && (
                      <p className="px-4 pb-1 pt-3 text-[10px] uppercase tracking-[0.14em] text-zinc-500">
                        Memories
                      </p>
                    )}
                    <button
                      id={`atlas-search-${i}`}
                      role="option"
                      aria-selected={selected}
                      onMouseEnter={() => setActive(i)}
                      onClick={() => go(it)}
                      className={cn(
                        "flex w-full items-start gap-3 px-4 py-2.5 text-left transition",
                        selected ? "bg-white/[0.06]" : "hover:bg-white/[0.03]"
                      )}
                    >
                      <span className="mt-0.5 shrink-0 text-zinc-500">
                        {it.kind === "page" ? (
                          <IconSearch className="h-4 w-4" />
                        ) : it.kind === "memory" ? (
                          <IconBrain className="h-4 w-4" />
                        ) : it.hit.kind === "voice" ? (
                          <IconMic className="h-4 w-4" />
                        ) : (
                          <IconChat className="h-4 w-4" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        {it.kind === "page" ? (
                          <>
                            <span className="block text-sm text-zinc-200">{it.hit.label}</span>
                            <span className="mt-0.5 block text-[11px] text-zinc-500">{it.hit.hint}</span>
                          </>
                        ) : it.kind === "message" ? (
                          <>
                            <span className="block truncate text-sm text-zinc-200">{it.hit.title}</span>
                            <span className="mt-0.5 block text-xs leading-relaxed text-zinc-400">
                              <span className="text-zinc-500">{it.hit.role === "user" ? `${OWNER_NAME}: ` : "ATLAS: "}</span>
                              <Snippet text={it.hit.snippet} />
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="block text-sm leading-relaxed text-zinc-200">{it.hit.content}</span>
                            <span className="mt-0.5 block text-[11px] text-zinc-500">
                              {it.hit.category} · importance {it.hit.importance}
                            </span>
                          </>
                        )}
                      </span>
                      <span className="shrink-0 text-[11px] tabular-nums text-zinc-500">
                        {it.kind === "page" ? "Go" : timeAgo(it.hit.at)}
                      </span>
                    </button>
                  </div>
                );
              })}
            </>
          )}
        </div>
        <div className="flex items-center justify-between border-t border-white/[0.06] px-4 py-2 text-[10px] text-zinc-500">
          <span>↑↓ to move · Enter to open · Esc to close</span>
          <span className="hidden lg:inline">⌘K</span>
        </div>
      </div>
    </div>
  );
}
