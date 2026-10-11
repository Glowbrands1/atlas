"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Card,
  EmptyState,
  ImportanceDots,
  PageHeader,
  SectionLabel,
  cn,
  inputBase,
  timeAgo,
  getJSON,
  sendJSON,
} from "@/components/ui";
import { IconCouncil, IconSparkle, IconSend, IconBrain } from "@/components/icons";
import { Markdown } from "@/components/markdown";
import type { MemoryItem as Memory } from "@/lib/types";
import { isCouncilSeat } from "@/lib/seats";

/**
 * Learning — the window into ATLAS's mind.
 * Left: the Council — deliberations rendered as AIs talking to each other.
 * Right: what ATLAS has recently learned and applied about the Owner.
 */

interface Turn {
  id: number;
  speaker: string;
  model: string;
  role: string; // advisor | synthesis
  content: string;
  ok: boolean;
  round?: number | null;
}
interface Session {
  id: number;
  question: string;
  mode: string; // solo | council
  createdAt: string;
  turns: Turn[];
}
interface LearningData {
  recent: Memory[];
  bySource: { source: string; n: number }[];
  totals: { active: number; archived: number; merged: number };
}

const SPEAKERS: Record<
  string,
  { name: string; sub: string; grad: string; text: string; ring: string }
> = {
  analyst: {
    name: "Analyst",
    sub: "ATLAS · internal seat",
    grad: "from-sky-300 via-sky-500 to-sky-800",
    text: "text-sky-300",
    ring: "border-sky-500/30",
  },
  skeptic: {
    name: "Skeptic",
    sub: "ATLAS · internal seat",
    grad: "from-amber-300 via-amber-500 to-amber-800",
    text: "text-amber-300",
    ring: "border-amber-500/30",
  },
  visionary: {
    name: "Visionary",
    sub: "ATLAS · internal seat",
    grad: "from-violet-300 via-violet-500 to-violet-800",
    text: "text-violet-300",
    ring: "border-violet-500/30",
  },
  openai: {
    name: "GPT",
    sub: "OpenAI · advisor",
    grad: "from-teal-200 via-teal-400 to-teal-700",
    text: "text-teal-300",
    ring: "border-teal-500/30",
  },
  xai: {
    name: "Grok",
    sub: "xAI · advisor",
    grad: "from-zinc-200 via-zinc-400 to-zinc-700",
    text: "text-zinc-300",
    ring: "border-zinc-500/30",
  },
  gemini: {
    name: "Gemini",
    sub: "Google · advisor",
    grad: "from-blue-200 via-blue-400 to-indigo-700",
    text: "text-blue-300",
    ring: "border-blue-500/30",
  },
  groq: {
    name: "Groq",
    sub: "Groq · advisor",
    grad: "from-rose-200 via-rose-400 to-rose-700",
    text: "text-rose-300",
    ring: "border-rose-500/30",
  },
  deepseek: {
    name: "DeepSeek",
    sub: "DeepSeek · advisor",
    grad: "from-indigo-200 via-indigo-400 to-indigo-800",
    text: "text-indigo-300",
    ring: "border-indigo-500/30",
  },
  mistral: {
    name: "Mistral",
    sub: "Mistral · advisor",
    grad: "from-orange-200 via-orange-400 to-orange-700",
    text: "text-orange-300",
    ring: "border-orange-500/30",
  },
  atlas: {
    name: "ATLAS",
    sub: "synthesis",
    grad: "from-emerald-200 via-emerald-400 to-emerald-800",
    text: "text-emerald-300",
    ring: "border-emerald-500/40",
  },
};

function speakerMeta(s: string) {
  return (
    SPEAKERS[s] ?? {
      name: s,
      sub: "advisor",
      grad: "from-zinc-300 via-zinc-500 to-zinc-700",
      text: "text-zinc-300",
      ring: "border-zinc-600/40",
    }
  );
}

function Avatar({ speaker, size = "h-8 w-8" }: { speaker: string; size?: string }) {
  const m = speakerMeta(speaker);
  return (
    <div
      className={cn(
        size,
        "shrink-0 rounded-full bg-gradient-to-br shadow-lg",
        m.grad
      )}
      title={`${m.name} — ${m.sub}`}
    />
  );
}

function TurnBubble({ turn, index }: { turn: Turn; index: number }) {
  const m = speakerMeta(turn.speaker);
  const isSynthesis = turn.role === "synthesis";
  const right = !isSynthesis && index % 2 === 1;

  if (isSynthesis) {
    return (
      <div className="animate-in mt-1 rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.06] p-4">
        <div className="flex items-center gap-2.5">
          <Avatar speaker="atlas" size="h-7 w-7" />
          <div>
            <p className="text-xs font-semibold text-emerald-300">ATLAS</p>
            <p className="text-[10px] text-zinc-600">
              synthesis · {turn.model || "primary brain"}
            </p>
          </div>
        </div>
        <div className="mt-2.5 text-sm leading-relaxed text-zinc-200">
          <Markdown text={turn.content} />
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex max-w-[92%] items-start gap-2.5",
        right ? "slide-in-r ml-auto flex-row-reverse" : "slide-in-l",
        index === 1 ? "d2" : index === 2 ? "d4" : "d1"
      )}
    >
      <Avatar speaker={turn.speaker} />
      <div
        className={cn(
          "rounded-2xl border bg-white/[0.03] px-3.5 py-2.5",
          m.ring,
          right ? "rounded-tr-md" : "rounded-tl-md"
        )}
      >
        <p className={cn("text-xs font-semibold", m.text)}>
          {m.name}
          <span className="ml-2 font-normal text-zinc-600">{m.sub}</span>
        </p>
        <div className="mt-1 text-[13px] leading-relaxed text-zinc-300">
          {turn.ok && turn.content !== "(no answer)" ? (
            <Markdown text={turn.content} />
          ) : (
            <p className="text-zinc-500">
              (couldn&apos;t answer this round
              {turn.content && turn.content !== "(no answer)"
                ? ` — ${turn.content.replace(/^seat error: /, "")}`
                : ""}
              )
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * A session the server is still working on: no synthesis yet, and started inside
 * the five-minute function limit. A deliberation takes about a hundred seconds
 * (three rounds, the synthesis, the Devil's Advocate), and the page used to show
 * it only once the request that started it returned - so a reload mid-debate
 * left a half-finished record and nothing saying more was coming.
 */
const LIVE_WINDOW_MS = 6 * 60 * 1000;
function isLiveSession(s: Session): boolean {
  return (
    !s.turns.some((t) => t.role === "synthesis") &&
    Date.now() - new Date(s.createdAt).getTime() < LIVE_WINDOW_MS
  );
}

function SessionView({
  session,
  open,
  live = false,
}: {
  session: Session;
  open: boolean;
  live?: boolean;
}) {
  const [expanded, setExpanded] = useState(open);
  const advisors = session.turns.filter((t) => t.role === "advisor");
  const synthesis = session.turns.filter((t) => t.role === "synthesis");
  const round = advisors.reduce((m, t) => Math.max(m, t.round ?? 0), 0);
  return (
    <Card className="card-accent overflow-hidden" >
      <button
        onClick={() => setExpanded((e) => !e)}
        className="flex w-full items-start justify-between gap-3 p-4 text-left"
      >
        <div>
          <p className="text-sm font-medium leading-snug text-zinc-200">
            {session.question}
          </p>
          <p className="mt-1 text-[11px] text-zinc-600">
            {session.mode === "council" ? "full council" : "internal seats"} ·{" "}
            {advisors.length} voices · {timeAgo(session.createdAt)}
          </p>
          {live && (
            <p className="mt-1.5 flex items-center gap-2 text-[11px] text-fuchsia-300">
              <span className="dot-pulse">
                <span />
                <span />
                <span />
              </span>
              Still deliberating, round {round || 1}. This updates by itself, so you can leave and come back.
            </p>
          )}
        </div>
        <div className="flex shrink-0 -space-x-1.5 pt-0.5">
          {advisors.slice(0, 4).map((t) => (
            <Avatar key={t.id} speaker={t.speaker} size="h-6 w-6" />
          ))}
        </div>
      </button>
      {expanded && (
        <div className="flex flex-col gap-3 border-t border-white/[0.05] p-4">
          {synthesis.map((t) => (
            <TurnBubble key={t.id} turn={t} index={99} />
          ))}
          {advisors.map((t, i) => (
            <TurnBubble key={t.id} turn={t} index={i} />
          ))}
        </div>
      )}
    </Card>
  );
}

function Deliberating() {
  return (
    <Card className="animate-in p-5">
      <div className="flex items-center gap-3">
        <div className="flex -space-x-2">
          {["analyst", "skeptic", "visionary"].map((s, i) => (
            <div key={s} className={cn("float-y", i === 1 && "d2", i === 2 && "d4")}>
              <Avatar speaker={s} />
            </div>
          ))}
        </div>
        <div>
          <p className="text-sm text-zinc-300">The council is deliberating…</p>
          <p className="text-[11px] text-zinc-600">
            ATLAS's call pinned on top — debate replay below
          </p>
        </div>
        <span className="dot-pulse ml-auto">
          <span />
          <span />
          <span />
        </span>
      </div>
    </Card>
  );
}

const SOURCE_LABEL: Record<string, string> = {
  conversation: "learned in chat",
  consolidation: "merged insight",
  tool: "noted by ATLAS",
  manual: "seeded",
  import: "imported",
};

export default function LearningPage() {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [providers, setProviders] = useState<{ id: string; available: boolean }[]>([]);
  const [learning, setLearning] = useState<LearningData | null>(null);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [liveIds, setLiveIds] = useState<number[]>([]);

  const load = useCallback(() => {
    getJSON<{ sessions: Session[]; providers?: { id: string; available: boolean }[] }>("/api/council")
      .then((d) => {
        setSessions(d.sessions);
        setProviders(d.providers ?? []);
        setLiveIds(d.sessions.filter(isLiveSession).map((s) => s.id));
      })
      .catch(() => setSessions([]));
    getJSON<LearningData>("/api/learning")
      .then(setLearning)
      .catch(() => {});
  }, []);

  useEffect(load, [load]);

  // While a deliberation is running - started here or before a reload - refresh
  // every few seconds so the debate fills in and the synthesis lands by itself.
  useEffect(() => {
    if (liveIds.length === 0 && !asking) return;
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [liveIds, asking, load]);

  async function convene() {
    const q = question.trim();
    if (!q || asking) return;
    setAsking(true);
    try {
      await sendJSON("/api/council", { question: q });
      setQuestion("");
      load();
    } catch {
      // council errors surface as an unchanged list; ATLAS logs server-side
    } finally {
      setAsking(false);
    }
  }

  const outsideCount = providers.filter((p) => isCouncilSeat(p.id) && p.available).length;
  const outsideLive = outsideCount > 0;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <PageHeader
          title="Learning"
          sub="ATLAS's council deliberations — and what she's newly learned about you."
        />

        <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
          {/* ── The Council ── */}
          <div className="min-w-0">
            <div className="animate-in mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <IconCouncil className="h-4 w-4 text-fuchsia-400" />
                <SectionLabel>The council</SectionLabel>
              </div>
              <span className="text-[11px] text-zinc-600">
                {outsideLive
                  ? `${outsideCount} outside advisor${outsideCount === 1 ? "" : "s"} live`
                  : "internal seats only — outside advisors join when keys are added"}
              </span>
            </div>

            <Card className="animate-in d1 mb-4 p-3">
              <div className="flex items-center gap-2">
                <input
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && convene()}
                  placeholder="Put a question to the council…"
                  disabled={asking}
                  className={cn(inputBase, "flex-1 border-0 bg-transparent focus:border-0")}
                />
                <button
                  onClick={convene}
                  disabled={asking || !question.trim()}
                  className="flex h-9 w-9 items-center justify-center rounded-xl bg-fuchsia-600/80 text-white transition hover:bg-fuchsia-500 disabled:opacity-30"
                  aria-label="Convene the council"
                >
                  <IconSend className="h-4 w-4" />
                </button>
              </div>
            </Card>

            <div className="flex flex-col gap-3">
              {asking && <Deliberating />}
              {sessions === null ? (
                [...Array(3)].map((_, i) => (
                  <div key={i} className="shimmer h-20 rounded-2xl" />
                ))
              ) : sessions.length === 0 && !asking ? (
                <Card className="p-6">
                  <EmptyState
                    icon={<IconCouncil className="h-7 w-7" />}
                    title="No deliberations yet"
                    sub="Ask something weighty above, or tell ATLAS in chat to 'consult the council' — every deliberation is replayed here."
                  />
                </Card>
              ) : (
                sessions.map((s, i) => (
                  <div key={s.id} className={cn("animate-in", i === 1 && "d2", i >= 2 && "d3")}>
                    <SessionView session={s} open={i === 0} live={liveIds.includes(s.id)} />
                  </div>
                ))
              )}
            </div>
          </div>

          {/* ── Newly learned ── */}
          <div className="min-w-0">
            <div className="animate-in mb-3 flex items-center gap-2">
              <IconBrain className="h-4 w-4 text-teal-400" />
              <SectionLabel>Newly learned</SectionLabel>
            </div>

            {learning && (
              <div className="animate-in d1 mb-3 grid grid-cols-3 gap-2">
                {[
                  { label: "active", n: learning.totals.active, tone: "text-emerald-300" },
                  { label: "merged", n: learning.totals.merged, tone: "text-sky-300" },
                  { label: "archived", n: learning.totals.archived, tone: "text-zinc-400" },
                ].map((s) => (
                  <Card key={s.label} className="p-3 text-center">
                    <p className={cn("text-lg font-semibold tabular-nums", s.tone)}>
                      {s.n}
                    </p>
                    <p className="text-[10px] uppercase tracking-wider text-zinc-600">
                      {s.label}
                    </p>
                  </Card>
                ))}
              </div>
            )}

            <div className="flex flex-col gap-2">
              {learning === null ? (
                [...Array(6)].map((_, i) => (
                  <div key={i} className="shimmer h-14 rounded-2xl" />
                ))
              ) : learning.recent.length === 0 ? (
                <Card className="p-6">
                  <EmptyState
                    icon={<IconSparkle className="h-6 w-6" />}
                    title="Nothing yet"
                    sub="ATLAS learns from every conversation — new facts land here."
                  />
                </Card>
              ) : (
                learning.recent.map((m, i) => (
                  <div
                    key={m.id}
                    className={cn(
                      "pop-in glass glass-hover rounded-2xl px-3.5 py-2.5",
                      i < 8 && `d${Math.min(i + 1, 8)}`
                    )}
                  >
                    <p className="text-[13px] leading-relaxed text-zinc-300">
                      {m.content}
                    </p>
                    <div className="mt-1.5 flex items-center gap-2.5 text-[10px] text-zinc-600">
                      <span
                        className={cn(
                          m.source === "consolidation"
                            ? "text-sky-400/80"
                            : m.source === "conversation"
                              ? "text-teal-400/80"
                              : "text-emerald-500/80"
                        )}
                      >
                        {SOURCE_LABEL[m.source] ?? m.source}
                      </span>
                      <span className="text-zinc-700">{m.category}</span>
                      <ImportanceDots n={m.importance} />
                      <span className="ml-auto">{timeAgo(m.createdAt)}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
