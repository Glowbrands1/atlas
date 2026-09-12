"use client";

import { OWNER_NAME } from "@/lib/owner";
import { useEffect, useState } from "react";
import SubNav from "@/components/subnav";
import TodoList from "@/components/todolist";
import Link from "next/link";
import { Markdown } from "@/components/markdown";
import {
  BarRow,
  Card,
  EmptyState,
  PageHeader,
  SectionLabel,
  Stat,
  StatusPill,
  cn,
  timeAgo,
  getJSON,
} from "@/components/ui";
import { IconArrowUpRight, IconCalendar, IconFolder, IconPulse, IconSun } from "@/components/icons";
import { CENTRAL_TZ, fmtTime, fmtDay, centralDateStr } from "@/lib/dates";
import type { CalEvent } from "@/lib/types";

/**
 * Today — s07, the Hub B layout.
 *
 * A band (date eyebrow, the greeting as the big light headline, the brief's
 * title as the one line, three figures on the right) over a BENTO: the brief
 * is the lifted 2×2 tile, the schedule is a timeline down the right, then
 * the to-do list, the projects strip, memory and automations. Same data,
 * same /api/overview call, same TodoList; only the composition changed.
 */
interface Overview {
  now: string;
  events: CalEvent[];
  projects: {
    id: number;
    name: string;
    status: string;
    summary: string;
    updatedAt: string;
    entryCount: number;
  }[];
  memoryByCategory: { category: string; n: number }[];
  scheduledPrompts: {
    id: number;
    name: string;
    cadence: string;
    enabled: boolean;
    lastRunAt: string | null;
  }[];
  brief: { title: string; content: string; at: string } | null;
}

const CHI = CENTRAL_TZ;

export default function TodayPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    getJSON<Overview>("/api/overview")
      .then(setData)
      .catch(() => setFailed(true));
  }, []);

  const now = new Date();
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { timeZone: CHI, hour: "numeric", hour12: false }).format(now)
  );
  const salute =
    hour < 5 ? "Late night" : hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const dateLine = new Intl.DateTimeFormat("en-US", {
    timeZone: CHI,
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(now);

  const todayStr = centralDateStr(now);
  const todaysEvents = (data?.events ?? []).filter(
    (e) => centralDateStr(new Date(e.startsAt)) === todayStr
  );
  const upcoming = (data?.events ?? []).filter(
    (e) => centralDateStr(new Date(e.startsAt)) !== todayStr
  );

  const memTotal = (data?.memoryByCategory ?? []).reduce((a, c) => a + c.n, 0);
  const memMax = Math.max(1, ...(data?.memoryByCategory ?? []).map((c) => c.n));
  const memTop = [...(data?.memoryByCategory ?? [])].sort((a, b) => b.n - a.n).slice(0, 3);
  const prompts = data?.scheduledPrompts ?? [];
  const enabled = prompts.filter((p) => p.enabled).length;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        {/* a.92: Calendar and Messages live under Today now - the fold Owner
            chose when the Ledger took a top-level spot. */}
        <SubNav group="today" />

        {/* The greeting reads the clock, so server and client can disagree
            across an hour boundary; suppressHydrationWarning is the tool for
            text that legitimately varies with the clock. */}
        <PageHeader
          eyebrow={dateLine}
          title={
            <span suppressHydrationWarning>
              {salute}, <em>{OWNER_NAME}.</em>
            </span>
          }
          sub={
            data?.brief
              ? data.brief.title
              : "Your morning brief runs automatically around 6:00 AM Central. It'll be waiting here."
          }
          actions={
            data ? (
              <div className="band-stats" aria-label="Today at a glance">
                <Stat label="Today" value={todaysEvents.length} unit="events" />
                <Stat label="Memory" value={memTotal} unit="facts" />
                <Stat label="Automations" value={enabled} unit={`of ${prompts.length}`} />
              </div>
            ) : undefined
          }
        />

        {failed && (
          <Card className="mb-4 p-6 text-sm text-zinc-400">
            Couldn&apos;t load the overview — refresh to try again.
          </Card>
        )}

        <div className="bento">
          {/* ── The brief: the one lifted tile ── */}
          <Card className="animate-in d1 tile-glow flex flex-col p-5 lg:col-span-2 lg:row-span-2">
            <div className="tile-head">
              <SectionLabel>Morning brief</SectionLabel>
              {data?.brief && <span className="tile-meta">{timeAgo(data.brief.at)} · pulse</span>}
            </div>
            {data?.brief ? (
              <div className="mt-3 max-h-[30rem] overflow-y-auto pr-1 text-sm leading-relaxed text-zinc-300">
                <Markdown text={data.brief.content} />
              </div>
            ) : (
              <EmptyState
                icon={<IconSun className="h-6 w-6" />}
                title="No brief yet"
                sub="Your morning brief runs automatically around 6:00 AM. It'll be waiting here."
              />
            )}
          </Card>

          {/* ── The schedule: a timeline down the right ── */}
          <Card className="animate-in d2 flex flex-col p-5 lg:row-span-2">
            <div className="tile-head">
              <SectionLabel>Schedule</SectionLabel>
              <Link
                href="/calendar"
                className="text-zinc-600 transition hover:text-emerald-300"
                aria-label="Open the calendar"
              >
                <IconArrowUpRight className="h-4 w-4" />
              </Link>
            </div>
            {todaysEvents.length ? (
              <ol className="tl mt-4">
                {todaysEvents.map((e) => {
                  const past = new Date(e.startsAt) < now;
                  return (
                    <li
                      key={e.id}
                      className={cn("tl-ev", past && "tl-past", e.kind === "shared" && "tl-shared")}
                    >
                      <span className="tl-t">{fmtTime(e.startsAt)}</span>
                      <p className="tl-title">
                        {e.title}
                        {e.kind === "shared" && (
                          <span
                            className="ml-2 inline-block rounded-full border border-amber-400/30 bg-amber-400/10 px-1.5 align-middle text-[10px] font-medium uppercase tracking-wide text-amber-300"
                            title={`Shared calendar${e.calendar ? ` "${e.calendar}"` : ""} — someone else's, not yours`}
                          >
                            shared
                          </span>
                        )}
                      </p>
                      {e.notes && <small className="tl-note">{e.notes}</small>}
                    </li>
                  );
                })}
              </ol>
            ) : (
              <EmptyState
                icon={<IconCalendar className="h-6 w-6" />}
                title="Clear day"
                sub="Nothing on the calendar today."
              />
            )}
            {upcoming.length > 0 && (
              <div className="mt-auto pt-4">
                <p className="eyebrow">Next 7 days</p>
                <ul className="mt-2 space-y-1.5">
                  {upcoming.slice(0, 4).map((e) => (
                    <li key={e.id} className="flex items-center gap-2 text-xs">
                      <span className="w-20 shrink-0 font-mono text-[10.5px] text-zinc-500">
                        {fmtDay(e.startsAt)}
                      </span>
                      <span className="truncate text-zinc-300">{e.title}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Card>

          {/* ── To-do: add/check/delete inline ── */}
          <TodoList />

          {/* ── Active projects: a strip ── */}
          <Card className="animate-in d3 p-5 lg:col-span-2">
            <div className="tile-head">
              <SectionLabel>Active projects</SectionLabel>
              <Link
                href="/projects"
                className="text-zinc-600 transition hover:text-emerald-300"
                aria-label="Open projects"
              >
                <IconArrowUpRight className="h-4 w-4" />
              </Link>
            </div>
            {(data?.projects ?? []).length ? (
              <div className="strip mt-3">
                {(data?.projects ?? []).map((p) => (
                  <Link key={p.id} href="/projects" className="pcard">
                    <span className="pcard-n">
                      {p.name}
                      <StatusPill tone="green">{p.status}</StatusPill>
                    </span>
                    <small>{p.summary || "No summary yet."}</small>
                    <span className="pcard-meta">
                      {p.entryCount} entries · updated {timeAgo(p.updatedAt)}
                    </span>
                  </Link>
                ))}
              </div>
            ) : (
              <EmptyState
                icon={<IconFolder className="h-6 w-6" />}
                title="No active projects"
                sub="Create one on the Projects page — or just tell ATLAS about it in chat."
              />
            )}
          </Card>

          {/* ── Memory: one figure, the three biggest categories ── */}
          <Card className="animate-in d4 flex flex-col p-5">
            <div className="tile-head">
              <SectionLabel>Memory</SectionLabel>
              <Link
                href="/memory"
                className="text-zinc-600 transition hover:text-emerald-300"
                aria-label="Open memory"
              >
                <IconArrowUpRight className="h-4 w-4" />
              </Link>
            </div>
            <div className="big mt-3">
              {memTotal}
              <small>active facts · reflection 3:00 AM</small>
            </div>
            <div className="mt-4 space-y-2">
              {memTop.map((c) => (
                <BarRow
                  key={c.category}
                  label={c.category}
                  value={c.n}
                  max={memMax}
                  pct={memTotal ? Math.round((c.n / memTotal) * 100) : 0}
                />
              ))}
            </div>
          </Card>

          {/* ── Automations ── */}
          <Card className="animate-in d4 flex flex-col p-5">
            <div className="tile-head">
              <SectionLabel>Automations</SectionLabel>
              <Link
                href="/automations"
                className="text-zinc-600 transition hover:text-emerald-300"
                aria-label="Open automations"
              >
                <IconArrowUpRight className="h-4 w-4" />
              </Link>
            </div>
            {prompts.length ? (
              <div className="rows mt-3">
                {prompts.slice(0, 4).map((p) => (
                  <div key={p.id} className="row">
                    <span className={cn("dot", !p.enabled && "dot-off")} aria-hidden="true" />
                    <span className="truncate text-zinc-200">{p.name}</span>
                    <span className="row-r">
                      {p.cadence} · ran {timeAgo(p.lastRunAt)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState
                icon={<IconPulse className="h-6 w-6" />}
                title="No standing tasks"
                sub="Set one up on the Automations page and ATLAS will run it each morning."
              />
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
