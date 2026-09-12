"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, SectionLabel, cn, timeAgo, sendJSON } from "@/components/ui";

/**
 * a.106 - the project health strip (build queue item 5A): one row per
 * project - green / amber / red, last check, open findings - fed by the
 * nightly headless pass and a Check now button.
 *
 * a.109 (part B): a Repairs list under the rows - what ATLAS fixed herself
 * (reversible: Revert), what waits on the Owner (Apply / Decline, the diagnosis
 * and the patch's branch), and what she diagnosed and left alone.
 */

interface Finding {
  severity: string;
  text: string;
  evidence?: string;
  fix?: string;
}

interface GateResult {
  id: string;
  title: string;
  status: "pass" | "warn" | "fail" | "skip";
  findings: Finding[];
  ms: number;
}

interface StoredCheck {
  id: number;
  project: string;
  startedAt: string;
  status: "green" | "amber" | "red";
  gates: GateResult[];
}

const LIGHT: Record<string, string> = {
  green: "bg-emerald-500/10 text-emerald-300 border-emerald-500/25",
  amber: "bg-amber-500/10 text-amber-300 border-amber-500/25",
  red: "bg-red-500/10 text-red-300 border-red-500/25",
};

const GATE_TONE: Record<string, string> = {
  pass: "text-emerald-400",
  warn: "text-amber-300",
  fail: "text-red-300",
  skip: "text-zinc-500",
};

export interface RepairRow {
  id: number;
  project: string;
  code: string;
  mode: "auto" | "proposed" | "manual";
  status: string;
  severity: string;
  title: string;
  diagnosis: string;
  plan: Record<string, unknown>;
  result: Record<string, unknown>;
  root: string;
  next: string | null;
  createdAt: string;
  appliedAt: string | null;
}

export function findingCount(c: StoredCheck): number {
  return c.gates.reduce((n, g) => n + g.findings.length, 0);
}

/** One plain phrase per repair state, for the row label. */
export function repairLabel(r: RepairRow): string {
  switch (r.status) {
    case "applied":
      return "fixed by ATLAS";
    case "applied_by_owner":
      return "applied";
    case "queued":
      return r.mode === "proposed" ? "patch ready — needs your Apply" : "diagnosed, not touched";
    case "failed":
      return "repair failed";
    case "reverted":
      return "reverted";
    case "declined":
      return "declined";
    case "resolved":
      return "resolved";
    default:
      return r.status;
  }
}

const REPAIR_TONE: Record<string, string> = {
  applied: "text-emerald-300",
  applied_by_owner: "text-emerald-300",
  queued: "text-amber-300",
  failed: "text-red-300",
  reverted: "text-zinc-400",
  declined: "text-zinc-500",
  resolved: "text-zinc-500",
};

export default function ProjHealth() {
  const [checks, setChecks] = useState<StoredCheck[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState("");
  const [repairs, setRepairs] = useState<RepairRow[]>([]);
  const [openRepair, setOpenRepair] = useState<number | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(() => {
    const a = sendJSON("/api/admin/projects", { op: "latest" })
      .then((res) => res.json() as Promise<{ checks?: StoredCheck[] }>)
      .then((d) => setChecks(d.checks ?? []))
      .catch(() => {
        /* the strip stays empty; the cards below still work */
      });
    const b = sendJSON("/api/admin/projects", { op: "repairs" })
      .then((res) => res.json() as Promise<{ repairs?: RepairRow[] }>)
      .then((d) => setRepairs(d.repairs ?? []))
      .catch(() => {
        /* no repairs list; the rows above still render */
      });
    return Promise.all([a, b]).then(() => setLoaded(true));
  }, []);

  async function act(id: number, op: "apply" | "decline" | "revert") {
    setBusy(id);
    setErr("");
    try {
      const res = await sendJSON("/api/admin/projects", { op, id });
      const d = (await res.json().catch(() => null)) as { ok?: boolean; result?: { error?: string }; error?: string } | null;
      if (!res.ok || d?.ok === false) setErr(d?.result?.error ?? d?.error ?? `The ${op} did not go through.`);
      await load();
    } catch {
      setErr(`The ${op} did not answer.`);
    }
    setBusy(null);
  }

  useEffect(() => {
    load();
  }, [load]);

  async function runNow() {
    setRunning(true);
    setErr("");
    try {
      const res = await sendJSON("/api/admin/projects", { op: "run", repair: true });
      if (!res.ok) {
        const d = (await res.json().catch(() => null)) as { error?: string } | null;
        setErr(d?.error ?? "The check pass failed.");
      }
      await load();
    } catch {
      setErr("The check pass did not answer - it may still be running.");
    }
    setRunning(false);
  }

  if (!loaded) return null;

  return (
    <Card className="animate-in mb-4 p-5" data-testid="proj-health">
      <div className="flex items-center justify-between">
        <SectionLabel>Health</SectionLabel>
        <button
          className="rounded-full border border-zinc-800 px-3 py-1 text-[11px] text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200 disabled:opacity-40"
          onClick={runNow}
          disabled={running}
        >
          {running ? "Checking… (a few minutes)" : "Check now"}
        </button>
      </div>
      {err && <p className="mt-2 text-xs text-red-400">{err}</p>}
      {checks.length === 0 && (
        <p className="mt-3 text-xs text-zinc-600">
          No checks stored yet — the nightly pass runs with the morning pulse, or press Check now.
        </p>
      )}
      <ul className="mt-3 space-y-2">
        {checks.map((c) => {
          const isOpen = open === c.project;
          const findings = findingCount(c);
          return (
            <li key={c.project}>
              <button
                className="flex w-full flex-wrap items-center gap-3 rounded-xl px-2 py-1.5 text-left transition hover:bg-white/[0.03]"
                onClick={() => setOpen(isOpen ? null : c.project)}
              >
                <span
                  className={cn(
                    "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                    LIGHT[c.status] ?? LIGHT.amber
                  )}
                >
                  {c.status}
                </span>
                <span className="text-sm font-medium text-zinc-100">{c.project}</span>
                <span className="ml-auto text-xs text-zinc-600">
                  {findings === 0 ? "no findings" : `${findings} finding${findings === 1 ? "" : "s"}`} · checked{" "}
                  {timeAgo(c.startedAt)}
                </span>
              </button>
              {isOpen && (
                <ul className="mt-1 space-y-1.5 border-l border-white/[0.06] pb-2 pl-4">
                  {c.gates.map((g) => (
                    <li key={g.id}>
                      <p className="text-xs">
                        <span className={cn("font-medium", GATE_TONE[g.status] ?? "text-zinc-400")}>
                          {g.status}
                        </span>{" "}
                        <span className="text-zinc-300">{g.title}</span>
                        <span className="text-zinc-600"> · {g.ms} ms</span>
                      </p>
                      {g.findings.map((f, i) => (
                        <p key={i} className="mt-0.5 text-[11px] leading-relaxed text-zinc-500">
                          <span className="uppercase text-zinc-400">[{f.severity}]</span> {f.text}
                          {f.evidence && <span className="text-zinc-600"> — {f.evidence}</span>}
                        </p>
                      ))}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {repairs.length > 0 && (
        <div className="mt-4" data-testid="proj-repairs">
          <SectionLabel>Repairs</SectionLabel>
          <ul className="mt-2 space-y-1.5">
            {repairs.slice(0, 12).map((r) => {
              const isOpen = openRepair === r.id;
              const branch = typeof r.result.branch === "string" ? r.result.branch : typeof r.plan.branch === "string" ? r.plan.branch : null;
              return (
                <li key={r.id} className="rounded-xl px-2 py-1.5 transition hover:bg-white/[0.03]">
                  <div className="flex flex-wrap items-center gap-2">
                    <button className="min-w-0 flex-1 text-left" onClick={() => setOpenRepair(isOpen ? null : r.id)}>
                      <span className={cn("text-[11px] font-medium", REPAIR_TONE[r.status] ?? "text-zinc-400")}>{repairLabel(r)}</span>
                      <span className="ml-2 text-xs text-zinc-300">{r.project}</span>
                      <span className="ml-2 text-xs text-zinc-500">{r.title}</span>
                      {r.root && <span className="ml-2 text-[10px] text-zinc-600">(scratch)</span>}
                    </button>
                    {r.status === "queued" && r.mode === "proposed" && (
                      <>
                        <button
                          className="rounded-full border border-emerald-500/30 px-3 py-0.5 text-[11px] text-emerald-300 transition hover:border-emerald-400 disabled:opacity-40"
                          onClick={() => act(r.id, "apply")}
                          disabled={busy === r.id}
                        >
                          {busy === r.id ? "Applying…" : "Apply"}
                        </button>
                        <button
                          className="rounded-full border border-zinc-800 px-3 py-0.5 text-[11px] text-zinc-400 transition hover:border-zinc-700 disabled:opacity-40"
                          onClick={() => act(r.id, "decline")}
                          disabled={busy === r.id}
                        >
                          Decline
                        </button>
                      </>
                    )}
                    {r.status === "applied" && r.mode === "auto" && (
                      <button
                        className="rounded-full border border-zinc-800 px-3 py-0.5 text-[11px] text-zinc-400 transition hover:border-zinc-700 disabled:opacity-40"
                        onClick={() => act(r.id, "revert")}
                        disabled={busy === r.id}
                      >
                        {busy === r.id ? "Reverting…" : "Revert"}
                      </button>
                    )}
                    <span className="text-[11px] text-zinc-600">{timeAgo(r.appliedAt ?? r.createdAt)}</span>
                  </div>
                  {isOpen && (
                    <div className="mt-1.5 border-l border-white/[0.06] pl-3 text-[11px] leading-relaxed text-zinc-500">
                      <p className="whitespace-pre-wrap">{r.diagnosis}</p>
                      {branch && (
                        <p className="mt-1 text-zinc-400">
                          Branch <span className="font-mono">{branch}</span>
                          {typeof r.result.commit === "string" && <> · commit <span className="font-mono">{r.result.commit}</span></>}
                          {typeof r.result.verify === "string" && <> · verify {r.result.verify}</>}
                        </p>
                      )}
                      {Array.isArray(r.result.renames) && (r.result.renames as { from: string; to: string }[]).length > 0 && (
                        <p className="mt-1 text-zinc-400">
                          {(r.result.renames as { from: string; to: string }[]).map((x) => `${x.from} → ${x.to}`).join(" · ")}
                        </p>
                      )}
                      {typeof r.result.error === "string" && r.result.error && <p className="mt-1 text-red-400">{r.result.error}</p>}
                      {r.next && <p className="mt-1 text-zinc-400">{r.next}</p>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Card>
  );
}
