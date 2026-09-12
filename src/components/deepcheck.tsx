"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";
import { SectionLabel, StatusPill, cn } from "./ui";

/**
 * The deep check (s26, the Owner's ask): one button that runs a full analysis of
 * the whole project - static gates, behavioural gates, red team, soak - and
 * ends in their /brief format plus a /rate scorecard.
 *
 * The orchestration lives HERE rather than on the server because a single
 * Vercel Hobby request dies at 60 seconds and a real audit does not fit in
 * one. The browser walks the gate list, calling /api/checkup once per gate,
 * which also means the Owner watches it happen instead of staring at a spinner.
 */

interface Finding {
  severity: "critical" | "high" | "medium" | "low";
  text: string;
  evidence?: string;
  fix?: string;
}

interface StepResult {
  id: string;
  title: string;
  status: "pass" | "warn" | "fail" | "skip";
  findings: Finding[];
  metrics: Record<string, unknown>;
  repaired: string[];
  ms: number;
}

interface Step {
  id: string;
  title: string;
  detail: string;
}

const SEV: Record<Finding["severity"], { tone: string; label: string }> = {
  critical: { tone: "border-rose-500/30 bg-rose-500/[0.08] text-rose-200", label: "critical" },
  high: { tone: "border-orange-500/30 bg-orange-500/[0.08] text-orange-200", label: "high" },
  medium: { tone: "border-amber-500/25 bg-amber-500/[0.07] text-amber-200", label: "medium" },
  low: { tone: "border-sky-500/25 bg-sky-500/[0.06] text-sky-200", label: "low" },
};

function pretty(v: unknown): string {
  if (v === null || v === undefined) return "-";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(pretty).join(", ");
  return JSON.stringify(v);
}

/** The report arrives as markdown; its table gets real cells, not pipes. */
function Report({ text }: { text: string }) {
  const lines = text.split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (line.trim().startsWith("|")) {
      const block: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith("|")) {
        block.push(lines[i] ?? "");
        i++;
      }
      const rows = block
        .filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r))
        .map((r) =>
          r.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim())
        );
      const head = rows.shift() ?? [];
      out.push(
        <div key={"t" + k++} className="my-3 overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr>
                {head.map((h, j) => (
                  <th key={j} className="border-b border-white/10 px-2 py-1.5 font-medium text-zinc-400">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((cell, ci) => (
                    <td
                      key={ci}
                      className={cn(
                        "border-b border-white/[0.04] px-2 py-1.5 align-top text-zinc-300",
                        ci === 1 && "tabular-nums text-emerald-300"
                      )}
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }
    if (/^(WHAT I DID|WHAT WENT WRONG|NEXT STEPS)\s*$/.test(line.trim())) {
      out.push(
        <p key={"h" + k++} className="mt-4 text-[11px] font-medium uppercase tracking-[0.14em] text-emerald-400/80">
          {line.trim()}
        </p>
      );
      i++;
      continue;
    }
    if (/^RATE\b/.test(line.trim())) {
      out.push(
        <p key={"r" + k++} className="mt-5 text-sm font-semibold text-zinc-100">
          {line.trim()}
        </p>
      );
      i++;
      continue;
    }
    if (line.trim()) {
      out.push(
        <p key={"p" + k++} className="text-sm leading-relaxed text-zinc-300">
          {line}
        </p>
      );
    }
    i++;
  }
  return <div className="space-y-1">{out}</div>;
}

export default function DeepCheck({ compact = false }: { compact?: boolean }) {
  const [steps, setSteps] = useState<Step[]>([]);
  const [results, setResults] = useState<StepResult[]>([]);
  const [running, setRunning] = useState(false);
  const [current, setCurrent] = useState<string | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [allowFix, setAllowFix] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [elapsed, setElapsed] = useState(0);
  const cancel = useRef(false);

  const post = useCallback(async (body: unknown) => {
    const r = await fetch("/api/checkup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error("checkup " + r.status);
    return r.json();
  }, []);

  async function run() {
    setRunning(true);
    setResults([]);
    setReport(null);
    setErr(null);
    setElapsed(0);
    cancel.current = false;
    const t0 = Date.now();
    const tick = setInterval(() => setElapsed(Math.round((Date.now() - t0) / 1000)), 1000);
    try {
      const plan = (await post({ op: "plan" })) as { steps: Step[] };
      setSteps(plan.steps);
      const acc: StepResult[] = [];
      for (const s of plan.steps) {
        if (cancel.current) break;
        setCurrent(s.id);
        try {
          const res = (await post({ op: "run", step: s.id, fix: allowFix })) as StepResult;
          acc.push(res);
        } catch (e) {
          acc.push({
            id: s.id,
            title: s.title,
            status: "fail",
            findings: [
              {
                severity: "high",
                text: "This gate could not be reached.",
                evidence: e instanceof Error ? e.message : "request failed",
              },
            ],
            metrics: {},
            repaired: [],
            ms: 0,
          });
        }
        setResults([...acc]);
      }
      setCurrent(null);
      if (!cancel.current) {
        setCurrent("report");
        const rep = (await post({ op: "report", results: acc })) as { markdown: string };
        setReport(rep.markdown);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "the check could not start");
    } finally {
      clearInterval(tick);
      setCurrent(null);
      setRunning(false);
    }
  }

  const done = results.length;
  const total = steps.length || 15;
  const tally = results.flatMap((r) => r.findings);
  const counts = {
    critical: tally.filter((f) => f.severity === "critical").length,
    high: tally.filter((f) => f.severity === "high").length,
    medium: tally.filter((f) => f.severity === "medium").length,
    low: tally.filter((f) => f.severity === "low").length,
  };
  const repaired = results.flatMap((r) => r.repaired);

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <SectionLabel>Deep check</SectionLabel>
          {!compact && (
            <p className="mt-2 max-w-xl text-xs leading-relaxed text-zinc-500">
              Fifteen gates over the whole project: version and repository integrity, every route,
              the auth boundary, a red team on the input surface, security headers, a scan for
              committed credentials, the database, memory hygiene, a live ping to every brain, the
              whole voice chain, Google, a soak on the hot endpoints, deployments and the scheduled
              jobs. It ends with a brief and a scorecard. Give it a few minutes.
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-400">
            <input
              type="checkbox"
              checked={allowFix}
              onChange={(e) => setAllowFix(e.target.checked)}
              disabled={running}
              className="h-3.5 w-3.5 accent-emerald-500"
            />
            repair what is safe
          </label>
          {running ? (
            <button
              onClick={() => {
                cancel.current = true;
              }}
              className="rounded-xl border border-white/10 px-4 py-2 text-sm text-zinc-300 transition hover:border-white/25"
            >
              Stop
            </button>
          ) : (
            <button
              onClick={run}
              className="rounded-full bg-emerald-400 px-4 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-300"
            >
              {results.length ? "Run again" : "Run the deep check"}
            </button>
          )}
        </div>
      </div>

      {(running || results.length > 0) && (
        <div className="mt-4">
          <div className="flex items-center gap-3">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-800">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-600 to-emerald-400 transition-all duration-500"
                style={{ width: Math.round((done / total) * 100) + "%" }}
              />
            </div>
            <span className="w-24 shrink-0 text-right text-[11px] tabular-nums text-zinc-500">
              {done}/{total} · {elapsed}s
            </span>
          </div>
          {current && (
            <p className="mt-2 text-xs text-zinc-500">
              {current === "report"
                ? "Writing the report…"
                : "Running: " + (steps.find((s) => s.id === current)?.title ?? current)}
            </p>
          )}
        </div>
      )}

      {err && (
        <p className="mt-4 rounded-xl border border-rose-500/25 bg-rose-500/[0.07] px-4 py-3 text-sm text-rose-200">
          {err}
        </p>
      )}

      {results.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2">
          <StatusPill tone={counts.critical + counts.high > 0 ? "amber" : "green"}>
            {counts.critical} critical · {counts.high} high · {counts.medium} medium · {counts.low} low
          </StatusPill>
          {repaired.length > 0 && <StatusPill tone="sky">{repaired.length} repaired</StatusPill>}
        </div>
      )}

      {results.length > 0 && (
        <div className="mt-4 space-y-1.5">
          {results.map((r) => (
            <div key={r.id} className="rounded-xl border border-white/[0.05] bg-white/[0.02]">
              <button
                onClick={() => setExpanded((e) => ({ ...e, [r.id]: !e[r.id] }))}
                className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <span
                    className={cn(
                      "h-2 w-2 shrink-0 rounded-full",
                      r.status === "pass" && "bg-emerald-400",
                      r.status === "warn" && "bg-amber-400",
                      r.status === "fail" && "bg-rose-400",
                      r.status === "skip" && "bg-zinc-600"
                    )}
                  />
                  <span className="truncate text-sm text-zinc-200">{r.title}</span>
                  {r.findings.length > 0 && (
                    <span className="shrink-0 text-[11px] text-zinc-500">
                      {r.findings.length} finding{r.findings.length === 1 ? "" : "s"}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-[11px] tabular-nums text-zinc-600">
                  {(r.ms / 1000).toFixed(1)}s
                </span>
              </button>
              {expanded[r.id] && (
                <div className="space-y-2 border-t border-white/[0.05] px-3.5 py-3">
                  {r.findings.map((f, i) => (
                    <div key={i} className={cn("rounded-lg border px-3 py-2", SEV[f.severity].tone)}>
                      <p className="text-xs font-medium">
                        [{SEV[f.severity].label}] {f.text}
                      </p>
                      {f.evidence && <p className="mt-1 font-mono text-[11px] opacity-80">{f.evidence}</p>}
                      {f.fix && <p className="mt-1 text-[11px] opacity-90">Fix: {f.fix}</p>}
                    </div>
                  ))}
                  {r.repaired.map((x, i) => (
                    <p
                      key={"rep" + i}
                      className="rounded-lg border border-emerald-400/25 bg-emerald-500/[0.07] px-3 py-2 text-xs text-emerald-200"
                    >
                      Repaired: {x}
                    </p>
                  ))}
                  {Object.keys(r.metrics).length > 0 && (
                    <dl className="grid gap-x-4 gap-y-1 pt-1 sm:grid-cols-2">
                      {Object.entries(r.metrics).map(([k, v]) => (
                        <div
                          key={k}
                          className="flex items-baseline justify-between gap-3 border-b border-white/[0.04] py-1"
                        >
                          <dt className="shrink-0 text-[11px] text-zinc-500">{k}</dt>
                          <dd className="truncate text-right text-[11px] text-zinc-400" title={pretty(v)}>
                            {pretty(v)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  {r.findings.length === 0 && r.repaired.length === 0 && (
                    <p className="text-xs text-emerald-300/80">Clean.</p>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {report && (
        <div className="mt-5 rounded-2xl border border-white/[0.06] bg-black/30 p-5">
          <div className="flex items-center justify-between">
            <SectionLabel>Report</SectionLabel>
            <button
              onClick={() => navigator.clipboard?.writeText(report).catch(() => {})}
              className="rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-zinc-400 transition hover:border-white/25 hover:text-zinc-100"
            >
              Copy
            </button>
          </div>
          <div className="mt-3">
            <Report text={report} />
          </div>
        </div>
      )}
    </div>
  );
}
