"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Card,
  PageHeader,
  SectionLabel,
  btnGhost,
  btnPrimary,
  cn,
  getJSON,
  inputBase,
  sendJSON,
} from "@/components/ui";
import { useCalendarHeartbeat } from "@/components/calendarsync";
import SubNav from "@/components/subnav";
import {
  IconChevronLeft,
  IconChevronRight,
  IconLink,
  IconPlus,
  IconRefresh,
  IconTrash,
  IconX,
} from "@/components/icons";
import { fmtTime } from "@/lib/dates";
import type { CalEvent as Ev } from "@/lib/types";

interface CalSource {
  id: number;
  name: string;
  url: string;
  enabled: boolean;
  lastSyncedAt: string | null;
  lastCount: number;
}

interface Occurrence extends Ev {
  date: string; // YYYY-MM-DD local
  projected: boolean;
}

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}


/** Project an event's occurrences into [from, to] (inclusive), local time. */
function occurrences(ev: Ev, from: Date, to: Date): Occurrence[] {
  const start = new Date(ev.startsAt);
  const out: Occurrence[] = [];
  if (!ev.recurrence) {
    if (start >= from && start <= to)
      out.push({ ...ev, date: ymd(start), projected: false });
    return out;
  }
  const cursor = new Date(start);
  let guard = 0;
  while (cursor <= to && guard++ < 500) {
    if (cursor >= from)
      out.push({
        ...ev,
        date: ymd(cursor),
        projected: cursor.getTime() !== start.getTime(),
      });
    if (ev.recurrence === "daily") cursor.setDate(cursor.getDate() + 1);
    else if (ev.recurrence === "weekly") cursor.setDate(cursor.getDate() + 7);
    else if (ev.recurrence === "monthly") cursor.setMonth(cursor.getMonth() + 1);
    else break;
  }
  return out;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default function CalendarPage() {
  const today = new Date();
  const [anchor, setAnchor] = useState(
    new Date(today.getFullYear(), today.getMonth(), 1)
  );
  const [events, setEvents] = useState<Ev[]>([]);
  const [selected, setSelected] = useState<string>(ymd(today));
  const [showAdd, setShowAdd] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);

  // add form
  const [fTitle, setFTitle] = useState("");
  const [fDate, setFDate] = useState(ymd(today));
  const [fTime, setFTime] = useState("09:00");
  const [fDuration, setFDuration] = useState("60");
  const [fNotes, setFNotes] = useState("");
  const [fRec, setFRec] = useState("");

  // import form
  const [icsUrl, setIcsUrl] = useState("");
  const [sources, setSources] = useState<CalSource[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);

  const loadSources = useCallback(() => {
    getJSON<{ sources: CalSource[] }>("/api/calendar/sources")
      .then((d) => setSources(d.sources))
      .catch(() => {});
  }, []);
  useEffect(loadSources, [loadSources]);

  const monthStart = anchor;
  const monthEnd = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0, 23, 59, 59);
  const gridStart = new Date(monthStart);
  gridStart.setDate(gridStart.getDate() - gridStart.getDay());
  const gridEnd = new Date(monthEnd);
  gridEnd.setDate(gridEnd.getDate() + (6 - gridEnd.getDay()));

  const load = useCallback(() => {
    getJSON<{ events: Ev[] }>(`/api/events?from=${gridStart.toISOString()}&to=${gridEnd.toISOString()}`)
      .then((d) => setEvents(d.events))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor]);

  useEffect(load, [load]);

  // a.18 (the Owner's ask): stay in step with Google Calendar by itself. a.67
  // moved the heartbeat itself into the shell so every page gets it; this
  // page keeps the callback, because it is the one surface that should
  // repaint the moment something actually moves.
  useCalendarHeartbeat(load);

  const byDay = useMemo(() => {
    const map = new Map<string, Occurrence[]>();
    for (const ev of events) {
      for (const occ of occurrences(ev, gridStart, gridEnd)) {
        const list = map.get(occ.date) ?? [];
        list.push(occ);
        map.set(occ.date, list);
      }
    }
    for (const list of map.values())
      list.sort(
        (a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime()
      );
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events, anchor]);

  const cells: Date[] = [];
  for (let d = new Date(gridStart); d <= gridEnd; d.setDate(d.getDate() + 1))
    cells.push(new Date(d));

  const monthLabel = new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
  }).format(anchor);

  const selectedList = byDay.get(selected) ?? [];
  const selectedLabel = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date(selected + "T12:00:00"));

  async function addEvent() {
    if (!fTitle.trim()) return;
    setBusyMsg("Adding…");
    const startsAt = new Date(`${fDate}T${fTime}:00`);
    const endsAt = new Date(startsAt.getTime() + Number(fDuration) * 60000);
    const res = await sendJSON("/api/events", {
        title: fTitle.trim(),
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        notes: fNotes.trim(),
        recurrence: fRec || null,
      }).catch(() => null);
    setBusyMsg(null);
    if (res?.ok) {
      setFTitle("");
      setFNotes("");
      setFRec("");
      setShowAdd(false);
      setSelected(fDate);
      load();
    } else {
      setBusyMsg("Couldn't add that — check the fields.");
    }
  }

  async function removeEvent(id: number) {
    await fetch(`/api/events?id=${id}`, { method: "DELETE" }).catch(() => {});
    load();
  }

  async function importIcs(payload: { url?: string; ics?: string }) {
    setBusyMsg("Importing…");
    const res = await sendJSON("/api/events/import", payload).catch(() => null);
    if (res?.ok) {
      const d = await res.json();
      setBusyMsg(`Imported ${d.added} events (${d.skipped} already known).`);
      setIcsUrl("");
      load();
    } else {
      const d = await res?.json().catch(() => null);
      setBusyMsg(d?.error ?? "Import failed.");
    }
  }

  async function keepSynced() {
    const url = icsUrl.trim();
    if (!url) return;
    setBusyMsg("Linking + first sync…");
    const name = /calendar\.google\.com/i.test(url)
      ? "Google Calendar"
      : url.replace(/^(webcal|https):\/\//i, "").split("/")[0];
    const res = await sendJSON("/api/calendar/sources", { name, url }).catch(() => null);
    const d = await res?.json().catch(() => null);
    if (res?.ok && d?.ok) {
      setBusyMsg(
        `Linked "${d.name}" — ${d.stats?.added ?? 0} new events (re-syncs every morning).`
      );
      setIcsUrl("");
      loadSources();
      load();
    } else {
      setBusyMsg(d?.error ?? "Couldn't link that feed.");
    }
  }

  async function syncNow(id: number) {
    setBusyMsg("Syncing…");
    const res = await sendJSON("/api/calendar/sources", { id, sync: true }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusyMsg(
      d?.ok
        ? `Synced "${d.name}" — ${d.stats?.added ?? 0} new, ${d.stats?.skipped ?? 0} known.`
        : (d?.error ?? "Sync failed.")
    );
    loadSources();
    load();
  }

  async function removeSource(id: number) {
    await sendJSON("/api/calendar/sources", { id }, "DELETE").catch(() => {});
    loadSources();
  }

  function onFilePicked(file: File | undefined) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => importIcs({ ics: String(reader.result ?? "") });
    reader.readAsText(file);
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <SubNav group="today" />
        <PageHeader
          title="Calendar"
          sub="ATLAS sees everything here — she'll factor it into briefs and plans."
          actions={
            <>
              <button className={btnGhost} onClick={() => setShowImport((v) => !v)}>
                <IconLink className="h-4 w-4" /> Import
              </button>
              <button
                className={btnPrimary}
                onClick={() => {
                  setFDate(selected);
                  setShowAdd((v) => !v);
                }}
              >
                <IconPlus className="h-4 w-4" /> Add event
              </button>
            </>
          }
        />

        {busyMsg && (
          <Card className="animate-in mb-4 flex items-center justify-between px-4 py-3 text-sm text-zinc-300">
            {busyMsg}
            <button
              onClick={() => setBusyMsg(null)}
              className="text-zinc-600 hover:text-zinc-300"
            >
              <IconX className="h-4 w-4" />
            </button>
          </Card>
        )}

        {showImport && (
          <Card className="animate-in mb-4 p-5">
            <SectionLabel>Import a calendar</SectionLabel>
            <p className="mt-2 text-xs leading-relaxed text-zinc-500">
              Paste a calendar subscription link (Apple/Google export a{" "}
              <span className="text-zinc-400">webcal:// or .ics URL</span>) or upload
              an .ics file. Re-importing is safe — duplicates are skipped.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <input
                value={icsUrl}
                onChange={(e) => setIcsUrl(e.target.value)}
                placeholder="webcal://… or https://….ics"
                className={cn(inputBase, "min-w-64 flex-1")}
              />
              <button
                className={btnPrimary}
                disabled={!icsUrl.trim()}
                onClick={keepSynced}
                title="Save this feed — ATLAS re-syncs it every morning"
              >
                <IconRefresh className="h-4 w-4" /> Link & keep synced
              </button>
              <button
                className={btnGhost}
                disabled={!icsUrl.trim()}
                onClick={() => importIcs({ url: icsUrl.trim() })}
              >
                Import once
              </button>
              <button className={btnGhost} onClick={() => fileRef.current?.click()}>
                Upload .ics
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".ics,text/calendar"
                className="hidden"
                onChange={(e) => onFilePicked(e.target.files?.[0])}
              />
            </div>

            {sources.length > 0 && (
              <div className="mt-4 border-t border-white/[0.05] pt-3">
                <SectionLabel>Synced calendars</SectionLabel>
                <ul className="mt-2 flex flex-col gap-1.5">
                  {sources.map((s) => (
                    <li
                      key={s.id}
                      className="flex items-center gap-3 rounded-xl bg-white/[0.02] px-3 py-2"
                    >
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm text-zinc-300">{s.name}</p>
                        <p className="text-[10px] text-zinc-600">
                          {s.lastSyncedAt
                            ? `synced ${new Date(s.lastSyncedAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · ${s.lastCount} events in feed`
                            : "not synced yet"}{" "}
                          · re-syncs each morning
                        </p>
                      </div>
                      <button
                        onClick={() => syncNow(s.id)}
                        className="text-zinc-500 transition hover:text-sky-300"
                        title="Sync now"
                      >
                        <IconRefresh className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => removeSource(s.id)}
                        className="text-zinc-600 transition hover:text-rose-300"
                        title="Remove (imported events stay)"
                      >
                        <IconTrash className="h-4 w-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Card>
        )}

        {showAdd && (
          <Card className="animate-in mb-4 p-5">
            <SectionLabel>New event</SectionLabel>
            <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <input
                value={fTitle}
                onChange={(e) => setFTitle(e.target.value)}
                placeholder="Title"
                className={cn(inputBase, "sm:col-span-2")}
                autoFocus
              />
              <input
                type="date"
                value={fDate}
                onChange={(e) => setFDate(e.target.value)}
                className={inputBase}
              />
              <input
                type="time"
                value={fTime}
                onChange={(e) => setFTime(e.target.value)}
                className={inputBase}
              />
              <select
                value={fDuration}
                onChange={(e) => setFDuration(e.target.value)}
                className={inputBase}
              >
                <option value="30">30 min</option>
                <option value="60">1 hour</option>
                <option value="90">90 min</option>
                <option value="120">2 hours</option>
                <option value="240">4 hours</option>
              </select>
              <select
                value={fRec}
                onChange={(e) => setFRec(e.target.value)}
                className={inputBase}
              >
                <option value="">One-time</option>
                <option value="daily">Repeats daily</option>
                <option value="weekly">Repeats weekly</option>
                <option value="monthly">Repeats monthly</option>
              </select>
              <input
                value={fNotes}
                onChange={(e) => setFNotes(e.target.value)}
                placeholder="Notes (optional)"
                className={cn(inputBase, "sm:col-span-2")}
              />
            </div>
            <div className="mt-3 flex gap-2">
              <button className={btnPrimary} onClick={addEvent} disabled={!fTitle.trim()}>
                Add
              </button>
              <button className={btnGhost} onClick={() => setShowAdd(false)}>
                Cancel
              </button>
            </div>
          </Card>
        )}

        <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
          {/* month grid */}
          <Card className="animate-in d1 p-4 sm:p-5">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-medium text-zinc-100">{monthLabel}</h2>
              <div className="flex items-center gap-1">
                <button
                  onClick={() =>
                    setAnchor(new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1))
                  }
                  className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-white/[0.05] hover:text-zinc-200"
                  aria-label="Previous month"
                >
                  <IconChevronLeft className="h-4 w-4" />
                </button>
                <button
                  onClick={() => {
                    setAnchor(new Date(today.getFullYear(), today.getMonth(), 1));
                    setSelected(ymd(today));
                  }}
                  className="rounded-lg px-2.5 py-1 text-xs text-zinc-400 transition hover:bg-white/[0.05] hover:text-zinc-100"
                >
                  Today
                </button>
                <button
                  onClick={() =>
                    setAnchor(new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1))
                  }
                  className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-white/[0.05] hover:text-zinc-200"
                  aria-label="Next month"
                >
                  <IconChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="grid grid-cols-7 gap-1">
              {WEEKDAYS.map((w) => (
                <p
                  key={w}
                  className="pb-1.5 text-center text-[10px] font-medium uppercase tracking-wider text-zinc-600"
                >
                  {w}
                </p>
              ))}
              {cells.map((d) => {
                const key = ymd(d);
                const inMonth = d.getMonth() === anchor.getMonth();
                const isToday = key === ymd(today);
                const isSelected = key === selected;
                const dayEvents = byDay.get(key) ?? [];
                return (
                  <button
                    key={key}
                    onClick={() => setSelected(key)}
                    className={cn(
                      "flex min-h-16 flex-col items-stretch rounded-lg border p-1.5 text-left transition sm:min-h-20",
                      isSelected
                        ? "border-emerald-500/50 bg-emerald-500/[0.07]"
                        : "border-transparent hover:border-white/[0.08] hover:bg-white/[0.03]",
                      !inMonth && "opacity-35"
                    )}
                  >
                    <span
                      className={cn(
                        "mb-1 inline-flex h-5 w-5 items-center justify-center rounded-full text-[11px] tabular-nums",
                        isToday
                          ? "bg-emerald-500 font-semibold text-zinc-950"
                          : "text-zinc-400"
                      )}
                    >
                      {d.getDate()}
                    </span>
                    <div className="hidden flex-col gap-0.5 sm:flex">
                      {dayEvents.slice(0, 2).map((e, i) => (
                        <span
                          key={i}
                          className="truncate rounded bg-emerald-500/15 px-1 py-0.5 text-[10px] leading-tight text-emerald-200"
                        >
                          {e.title}
                        </span>
                      ))}
                      {dayEvents.length > 2 && (
                        <span className="px-1 text-[10px] text-zinc-500">
                          +{dayEvents.length - 2} more
                        </span>
                      )}
                    </div>
                    {dayEvents.length > 0 && (
                      <div className="mt-auto flex gap-0.5 sm:hidden">
                        {dayEvents.slice(0, 3).map((_, i) => (
                          <span
                            key={i}
                            className="h-1 w-1 rounded-full bg-emerald-400"
                          />
                        ))}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </Card>

          {/* selected day */}
          <Card className="animate-in d2 h-fit p-5">
            <SectionLabel>{selectedLabel}</SectionLabel>
            {selectedList.length ? (
              <ul className="mt-3 space-y-3">
                {selectedList.map((e, i) => (
                  <li
                    key={`${e.id}-${i}`}
                    className="group rounded-xl border border-white/[0.05] bg-white/[0.02] p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-zinc-100">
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
                        <p className="mt-0.5 text-xs text-zinc-500">
                          {fmtTime(e.startsAt)}
                          {e.endsAt ? ` – ${fmtTime(e.endsAt)}` : ""}
                          {e.recurrence ? ` · ${e.recurrence}` : ""}
                        </p>
                        {e.notes && (
                          <p className="mt-1 text-xs leading-relaxed text-zinc-600">
                            {e.notes}
                          </p>
                        )}
                      </div>
                      {!e.projected && (
                        <button
                          onClick={() => removeEvent(e.id)}
                          className="p-1 text-zinc-700 opacity-0 transition group-hover:opacity-100 hover:text-red-400"
                          aria-label="Delete event"
                        >
                          <IconTrash className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-sm text-zinc-600">Nothing scheduled.</p>
            )}
            <button
              onClick={() => {
                setFDate(selected);
                setShowAdd(true);
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-zinc-700/80 px-3 py-2.5 text-sm text-zinc-400 transition hover:border-emerald-600/60 hover:text-emerald-300"
            >
              <IconPlus className="h-4 w-4" /> Add to this day
            </button>
          </Card>
        </div>
      </div>
    </div>
  );
}
