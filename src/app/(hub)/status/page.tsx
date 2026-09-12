"use client";

import { useCallback, useEffect, useState, type CSSProperties } from "react";
import SubNav from "@/components/subnav";
import {
  Card,
  EmptyState,
  PageHeader,
  SectionLabel,
  StatusPill,
  btnGhost,
  cn,
  inputBase,
  getJSON,
  sendJSON,
  timeAgo,
} from "@/components/ui";
import { IconSignal } from "@/components/icons";
import { fmtDay, fmtTime } from "@/lib/dates";
import type { SiteSummary } from "@/lib/uptime";
import type { SpendSummary } from "@/lib/claudespend";

interface Summary {
  sites: SiteSummary[];
  incidents: { site: string; startedAt: string; endedAt: string | null; cause: string }[];
  checks: number;
  lastRun: string | null;
}

const NAMES: Record<string, string> = {
  acme: "Acme",
  orion: "Orion",
  atlas: "A.T.L.A.S.",
};

function pct(v: number | null) {
  return v === null ? "—" : `${v.toFixed(2)}%`;
}

function ms(v: number | null) {
  return v === null ? "—" : `${v} ms`;
}

/** 72 bars, one per check - the newest on the right. */
function Sparkline({ recent }: { recent: SiteSummary["recent"] }) {
  if (!recent.length) return <div className="h-8 rounded bg-zinc-900/60" />;
  const max = Math.max(1, ...recent.map((r) => r.ms));
  return (
    <div className="flex h-8 items-end gap-[2px]" aria-hidden>
      {recent.map((r, i) => (
        <span
          key={i}
          title={`${r.ok ? "up" : "down"} · ${r.ms} ms · ${fmtTime(r.at)}`}
          className={cn(
            "flex-1 rounded-[1px] transition-[height] duration-500",
            r.ok ? "bg-emerald-400/70" : "bg-rose-400"
          )}
          style={{ height: `${r.ok ? Math.max(12, (r.ms / max) * 100) : 100}%` }}
        />
      ))}
    </div>
  );
}

function SiteCard({ s, i }: { s: SiteSummary; i: number }) {
  const down = s.last ? !s.last.ok : false;
  const hue = down ? "var(--hue-rose)" : "var(--hue-emerald)";
  return (
    <div style={{ ["--card-hue" as string]: hue } as CSSProperties}>
    <Card
      hover
      className={cn("card-accent animate-in p-5", i === 1 && "d1", i === 2 && "d2")}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <SectionLabel>{NAMES[s.site] ?? s.site}</SectionLabel>
          <a
            href={s.origin}
            target="_blank"
            rel="noreferrer"
            className="mt-1 block text-sm text-zinc-300 transition hover:text-emerald-300"
          >
            {s.origin.replace(/^https?:\/\//, "")}
          </a>
        </div>
        {s.last ? (
          <StatusPill tone={down ? "amber" : "green"}>
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                down ? "bg-rose-400" : "breathe bg-emerald-400"
              )}
            />
            {down ? "Down" : "Operational"}
          </StatusPill>
        ) : (
          <StatusPill tone="zinc">No checks yet</StatusPill>
        )}
      </div>

      <div className="mt-4">
        <Sparkline recent={s.recent} />
        <div className="mt-1 flex justify-between text-[10px] text-zinc-600">
          <span>{s.recent[0] ? timeAgo(s.recent[0].at) : ""}</span>
          <span>{s.last ? timeAgo(s.last.at) : ""}</span>
        </div>
      </div>

      <dl className="mt-4 grid grid-cols-3 gap-3 text-center">
        {[
          ["24 h", s.uptime24h],
          ["7 d", s.uptime7d],
          ["30 d", s.uptime30d],
        ].map(([k, v]) => (
          <div key={k as string} className="rounded-xl bg-white/[0.02] px-2 py-2.5">
            <dt className="text-[10px] uppercase tracking-[0.14em] text-zinc-600">{k as string}</dt>
            <dd
              className={cn(
                "mt-1 text-sm font-semibold tabular-nums",
                v === null ? "text-zinc-600" : (v as number) >= 99.9 ? "text-emerald-300" : (v as number) >= 99 ? "text-amber-300" : "text-rose-300"
              )}
            >
              {pct(v as number | null)}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-3 flex items-center justify-between text-xs text-zinc-500">
        <span>
          avg <span className="tabular-nums text-zinc-300">{ms(s.avgMs24h)}</span> · p95{" "}
          <span className="tabular-nums text-zinc-300">{ms(s.p95Ms24h)}</span>
        </span>
        <span className="truncate pl-3 text-zinc-600" title={s.last?.note}>
          {s.last?.note ?? ""}
        </span>
      </div>

      {s.openIncident && (
        <p className="mt-3 rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          Down since {fmtDay(s.openIncident.startedAt)} {fmtTime(s.openIncident.startedAt)} — {s.openIncident.cause}
        </p>
      )}
    </Card>
    </div>
  );
}

// ── Claude spend (a.79) ─────────────────────────────────────────────

function usd(n: number | null | undefined, digits = 2) {
  if (n === null || n === undefined) return "—";
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
function compact(n: number) {
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(0)}k` : String(n);
}
function shortModel(m: string) {
  return m.replace(/^claude-/, "").replace(/-\d{8}$/, "");
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "good" | "warn" | "bad" }) {
  return (
    <div className="rounded-xl bg-white/[0.02] px-3 py-3">
      <p className="text-[10px] uppercase tracking-[0.14em] text-zinc-600">{label}</p>
      <p
        className={cn(
          "mt-1 text-lg font-semibold tabular-nums",
          tone === "good" ? "text-emerald-300" : tone === "warn" ? "text-amber-300" : tone === "bad" ? "text-rose-300" : "text-zinc-100"
        )}
      >
        {value}
      </p>
      {sub && <p className="mt-0.5 text-[11px] text-zinc-500">{sub}</p>}
    </div>
  );
}

function SpendPanel() {
  const [data, setData] = useState<SpendSummary | null>(null);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    getJSON<SpendSummary>("/api/claude-spend")
      .then((d) => {
        setData(d);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function saveBalance() {
    const n = Number(draft.replace(/[$,\s]/g, ""));
    if (!Number.isFinite(n) || n < 0) return;
    setSaving(true);
    try {
      const r = await sendJSON("/api/claude-spend", { op: "balance", usd: n });
      if (r.ok) {
        setData((await r.json()) as SpendSummary);
        setDraft("");
      }
    } finally {
      setSaving(false);
    }
  }

  const p = data?.projection ?? null;
  // rows > 0 with parsed === 0 is "answered, understood nothing" - a.83.
  const shapeBlind = (data?.diagnostics ?? []).some((d) => d.rows > 0 && d.parsed === 0);
  const daysTone = p?.daysLeft === null || p?.daysLeft === undefined ? undefined : p.daysLeft <= 3 ? "bad" : p.daysLeft <= 10 ? "warn" : "good";
  const max = Math.max(0.01, ...(data?.days ?? []).map((d) => d.usd));
  const models = (() => {
    const m = new Map<string, number>();
    for (const d of data?.days ?? []) for (const [k, v] of Object.entries(d.byModel)) m.set(k, (m.get(k) ?? 0) + v);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  })();
  const modelMax = Math.max(0.01, ...models.map((x) => x[1]));

  return (
    <Card className="animate-in d2 mt-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <SectionLabel>Claude spend</SectionLabel>
          <p className="mt-1 text-sm text-zinc-500">
            {data?.configured
              ? `Read from Anthropic's cost and usage reports${data.at ? ` · ${timeAgo(data.at)}` : ""}.`
              : "Needs ANTHROPIC_ADMIN_KEY in Vercel (console.anthropic.com → Settings → Admin keys)."}
          </p>
        </div>
        {data?.balance && (
          <span className="text-[11px] text-zinc-600">
            balance entered {fmtDay(data.balance.asOf)} {fmtTime(data.balance.asOf)}
          </span>
        )}
      </div>

      {failed && <p className="mt-3 text-sm text-zinc-400">Couldn&apos;t load spend — refresh to try again.</p>}
      {data?.error && (
        <p className="mt-3 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          {shapeBlind ? data.error : `Anthropic answered with an error: ${data.error}`}
        </p>
      )}

      {data?.configured && data.diagnostics && (
        <p className="mt-2 text-[11px] text-zinc-600">
          {data.diagnostics
            .map((d) => `${d.report} \u00b7 ${d.buckets} buckets \u00b7 ${d.rows} rows \u00b7 ${d.parsed} parsed`)
            .join("    ")}
        </p>
      )}

      {data?.configured && !data.error && (
        <>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Tile label="Today" value={usd(data.totals.today)} />
            <Tile label="7 days" value={usd(data.totals.last7)} sub={p ? `${usd(p.dailyBurn7d)} / day` : undefined} />
            <Tile label="30 days" value={usd(data.totals.last30)} />
            <Tile label="Tokens out · 30 d" value={compact(data.totals.tokensOut30)} sub={`${compact(data.totals.tokensIn30)} in`} />
            <Tile
              label="Cache hit"
              value={data.totals.cacheHit30 === null ? "—" : `${data.totals.cacheHit30}%`}
              sub="of input tokens"
              tone={data.totals.cacheHit30 !== null && data.totals.cacheHit30 < 40 ? "warn" : undefined}
            />
            <Tile
              label="Refill in"
              value={p ? (p.daysLeft === null ? "—" : `${p.daysLeft} d`) : "—"}
              sub={p ? (p.refillDate ? `${p.refillDate} · ${usd(p.remaining)} left` : `${usd(p.remaining)} left`) : "enter a balance below"}
              tone={daysTone}
            />
          </div>

          <div className="mt-5">
            <div className="flex h-20 items-end gap-[3px]" aria-hidden>
              {data.days.map((d) => (
                <span
                  key={d.date}
                  title={`${d.date} · ${usd(d.usd)}`}
                  className="flex-1 rounded-[2px] bg-gradient-to-t from-emerald-600/70 to-emerald-400/90 transition-[height] duration-500"
                  style={{ height: `${Math.max(3, (d.usd / max) * 100)}%` }}
                />
              ))}
            </div>
            <div className="mt-1 flex justify-between text-[10px] text-zinc-600">
              <span>{data.days[0]?.date ?? ""}</span>
              <span>{data.days[data.days.length - 1]?.date ?? ""}</span>
            </div>
          </div>

          {models.length > 0 && (
            <ul className="mt-4 space-y-2">
              {models.map(([m, v]) => (
                <li key={m} className="flex items-center gap-3">
                  <span className="w-36 shrink-0 truncate text-xs text-zinc-400" title={m}>{shortModel(m)}</span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-800/80">
                    <div className="bar-grow h-full rounded-full bg-gradient-to-r from-emerald-600 to-emerald-400" style={{ width: `${(v / modelMax) * 100}%` }} />
                  </div>
                  <span className="w-20 shrink-0 text-right text-xs tabular-nums text-zinc-500">{usd(v)}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <form
        className="mt-5 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          saveBalance();
        }}
      >
        <label className="text-xs text-zinc-500" htmlFor="claude-balance">
          Credit balance in the console right now
        </label>
        <input
          id="claude-balance"
          inputMode="decimal"
          placeholder={data?.balance ? usd(data.balance.usd) : "$0.00"}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className={cn(inputBase, "w-32")}
        />
        <button type="submit" disabled={saving || !draft} className={btnGhost}>
          {saving ? "Saving…" : "Set balance"}
        </button>
        <span className="text-[11px] text-zinc-600">Anthropic reports spend, not what is left — this anchors the projection.</span>
      </form>
    </Card>
  );
}

export default function StatusPage() {
  const [data, setData] = useState<Summary | null>(null);
  const [failed, setFailed] = useState(false);
  const [checking, setChecking] = useState(false);

  const load = useCallback(() => {
    getJSON<Summary>("/api/uptime")
      .then((d) => {
        setData(d);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  async function checkNow() {
    setChecking(true);
    try {
      await sendJSON("/api/uptime", { op: "check" });
      load();
    } finally {
      setChecking(false);
    }
  }

  const allUp = data?.sites.length ? data.sites.every((s) => s.last?.ok !== false) : null;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <SubNav />
        <PageHeader
          title="Status"
          sub={
            data?.lastRun
              ? `Sites every five minutes from ATLAS's own heartbeat, and what Claude is costing. Last round ${timeAgo(data.lastRun)}.`
              : "Sites every five minutes from ATLAS's own heartbeat, and what Claude is costing."
          }
          actions={
            <>
              {allUp !== null && (
                <StatusPill tone={allUp ? "green" : "amber"}>
                  {allUp ? "All systems operational" : "Something is down"}
                </StatusPill>
              )}
              <button onClick={checkNow} disabled={checking} className={btnGhost}>
                <IconSignal className={cn("h-4 w-4", checking && "animate-pulse")} />
                {checking ? "Checking…" : "Check now"}
              </button>
            </>
          }
        />

        {failed && (
          <Card className="p-6 text-sm text-zinc-400">
            Couldn&apos;t load the status board — refresh to try again.
          </Card>
        )}

        {data && !data.sites.length && (
          <Card>
            <EmptyState
              icon={<IconSignal className="h-6 w-6" />}
              title="No sites configured"
              sub="The probe table in src/lib/sites.ts is empty."
            />
          </Card>
        )}

        <div className="grid gap-4 lg:grid-cols-3">
          {data?.sites.map((s, i) => (
            <SiteCard key={s.site} s={s} i={i} />
          ))}
        </div>

        <SpendPanel />

        <Card className="animate-in d3 mt-4 p-5">
          <div className="flex items-center justify-between">
            <SectionLabel>Incidents</SectionLabel>
            {data && (
              <span className="text-[11px] text-zinc-600">
                {data.checks} checks kept · 30 days
              </span>
            )}
          </div>
          {data && data.incidents.length === 0 && (
            <p className="mt-3 text-sm text-zinc-500">
              None recorded. You get one text when a site goes down and one when it comes back.
            </p>
          )}
          {data && data.incidents.length > 0 && (
            <ul className="mt-3 divide-y divide-white/[0.05]">
              {data.incidents.map((inc, i) => {
                const ended = inc.endedAt ? new Date(inc.endedAt) : null;
                const mins = ended
                  ? Math.max(1, Math.round((ended.getTime() - new Date(inc.startedAt).getTime()) / 60000))
                  : null;
                return (
                  <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm">
                    <span className={cn("h-2 w-2 rounded-full", ended ? "bg-zinc-600" : "bg-rose-400")} />
                    <span className="font-medium text-zinc-200">{NAMES[inc.site] ?? inc.site}</span>
                    <span className="text-zinc-500">
                      {fmtDay(inc.startedAt)} {fmtTime(inc.startedAt)}
                    </span>
                    <span className="text-zinc-400">{inc.cause}</span>
                    <span className="ml-auto text-xs tabular-nums text-zinc-500">
                      {ended ? `${mins} min` : "ongoing"}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
