"use client";

import { useState } from "react";
import { SectionLabel, cn, getJSON } from "./ui";

/**
 * Dave — the fast, friendly self-check (the Owner's ask). One button, a few
 * seconds, a plain verdict on health / integrations / stale data / cost. Its
 * heavyweight sibling, the DeepCheck below it, red-teams and soaks the whole
 * project over minutes; Dave is the daily "is everything alright?" glance.
 * ATLAS can run the same check from chat or voice (run_self_check).
 */

type Status = "ok" | "warn" | "fail" | "info";
interface DaveItem {
  area: string;
  label: string;
  status: Status;
  detail: string;
}
interface DaveReport {
  at: string;
  version: string;
  verdict: "all-clear" | "attention" | "problems";
  score: number;
  summary: string;
  items: DaveItem[];
}

const DOT: Record<Status, string> = {
  ok: "bg-emerald-500",
  warn: "bg-amber-500",
  fail: "bg-rose-500",
  info: "bg-zinc-500",
};
const VERDICT: Record<DaveReport["verdict"], { label: string; cls: string }> = {
  "all-clear": { label: "All clear", cls: "text-emerald-400" },
  attention: { label: "Worth a look", cls: "text-amber-400" },
  problems: { label: "Needs attention", cls: "text-rose-400" },
};

export default function DaveCheck() {
  const [report, setReport] = useState<DaveReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setReport(await getJSON<DaveReport>("/api/dave"));
    } catch {
      setError("Dave couldn't complete the check — try again.");
    } finally {
      setBusy(false);
    }
  }

  const areas = report
    ? [...new Set(report.items.map((i) => i.area))]
    : [];

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <div>
          <SectionLabel>Dave — self-check</SectionLabel>
          <p className="mt-1 text-sm text-zinc-500">
            A fast look at health, integrations, stale data and cost. Read-only.
          </p>
        </div>
        <button
          onClick={run}
          disabled={busy}
          className="shrink-0 rounded-full bg-emerald-400 px-4 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-300 disabled:opacity-40"
        >
          {busy ? "Checking…" : report ? "Run again" : "Run Dave"}
        </button>
      </div>

      {error && <p className="mt-4 text-sm text-rose-400">{error}</p>}

      {report && (
        <div className="mt-5">
          <div className="flex items-baseline justify-between gap-3">
            <p className={cn("text-lg font-medium", VERDICT[report.verdict].cls)}>
              {VERDICT[report.verdict].label}
            </p>
            <p className="text-sm text-zinc-500">
              {report.score}/100 · v{report.version}
            </p>
          </div>
          <p className="mt-1 text-sm text-zinc-400">{report.summary}</p>

          <div className="mt-4 space-y-4">
            {areas.map((area) => (
              <div key={area}>
                <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-zinc-600">
                  {area}
                </p>
                <ul className="mt-1.5 space-y-1.5">
                  {report.items
                    .filter((i) => i.area === area)
                    .map((i, k) => (
                      <li key={k} className="flex items-start gap-2.5 text-sm">
                        <span
                          className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", DOT[i.status])}
                          aria-hidden="true"
                        />
                        <span>
                          <span className="text-zinc-200">{i.label}</span>
                          <span className="text-zinc-500"> — {i.detail}</span>
                        </span>
                      </li>
                    ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
