import { db, projects, scheduledPrompts, outbox, googleAccounts, memories } from "@/db";
import { sql, eq } from "drizzle-orm";
import { providerStatus } from "./providers";
import { helperConfigured, helperLastSeen } from "./helper";
import { pushConfigured } from "./push";
import { embeddingsConfigured } from "./embeddings";
import { runSelfChecks, type SelfCheck } from "./selfcheck";
import { spendSummary } from "./claudespend";
import { OWNER_SMS_GATEWAY } from "./messaging";
import { OWNER_NAME } from "./owner";
import { automationOverdue } from "./cadence";
import pkg from "../../package.json";

/**
 * Dave — ATLAS's own self-check.
 *
 * The deep check (/api/checkup) is the 15-gate, multi-minute, red-teaming
 * developer audit. Dave is the friendly, fast counterpart the Owner asked for:
 * one call, a few seconds, plain-language verdict on the four things that
 * actually go wrong day to day — health, broken integrations, stale data, and
 * cost anomalies. It is READ-ONLY: Dave reports, it never changes anything.
 *
 * Every check is independent and guarded, so one failing probe degrades to a
 * single "couldn't check" line instead of taking the whole report down. They
 * run in parallel — Dave is meant to feel instant.
 *
 * Named after the overseer agent that audited this project; now that judgement
 * lives inside ATLAS so ${OWNER_NAME} can run it themselves, from a button or by
 * just asking her.
 */

export type DaveStatus = "ok" | "warn" | "fail" | "info";

export interface DaveItem {
  area: "Health" | "Integrations" | "Stale data" | "Cost" | "Config";
  label: string;
  status: DaveStatus;
  detail: string;
}

export interface DaveReport {
  at: string;
  version: string;
  verdict: "all-clear" | "attention" | "problems";
  score: number; // 0-100
  summary: string;
  items: DaveItem[];
}

const item = (
  area: DaveItem["area"],
  label: string,
  status: DaveStatus,
  detail: string
): DaveItem => ({ area, label, status, detail });

/** Age of a timestamp in hours, or null if never. */
function ageHours(t: Date | string | null | undefined): number | null {
  if (!t) return null;
  const ms = Date.now() - new Date(t).getTime();
  return ms / 3_600_000;
}
const relTime = (h: number) =>
  h < 1 ? `${Math.round(h * 60)}m ago` : h < 48 ? `${Math.round(h)}h ago` : `${Math.round(h / 24)}d ago`;

/** Run one guarded check; a throw becomes an "info: couldn't check" line. */
async function guard(
  area: DaveItem["area"],
  label: string,
  fn: () => Promise<DaveItem>
): Promise<DaveItem> {
  try {
    return await fn();
  } catch (err) {
    return item(area, label, "info", "Couldn't check: " + (err instanceof Error ? err.message.slice(0, 120) : "error"));
  }
}

export async function runDaveCheck(): Promise<DaveReport> {
  const checks: Promise<DaveItem>[] = [
    // ── Health ──────────────────────────────────────────────────────────
    guard("Health", "Database", async () => {
      const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(projects);
      return item("Health", "Database", "ok", `reachable — ${row.n} projects on file`);
    }),
    guard("Health", "Brains", async () => {
      const p = providerStatus();
      const live = p.filter((x) => x.available && x.id !== "stub");
      if (!live.length) return item("Health", "Brains", "fail", "no AI provider is available — ATLAS can't think");
      const anthropic = p.find((x) => x.id === "anthropic");
      if (!anthropic?.available)
        return item("Health", "Brains", "warn", `primary brain (Anthropic) is down; running on: ${live.map((x) => x.id).join(", ")}`);
      return item("Health", "Brains", "ok", `${live.length} online: ${live.map((x) => x.id).join(", ")}`);
    }),
    guard("Health", "Voice", async () => {
      const key = process.env.OPENAI_API_KEY;
      if (!key) return item("Health", "Voice", "info", "off — no OpenAI key set");
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 12_000);
      try {
        const res = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify({ session: { type: "realtime", model: process.env.REALTIME_MODEL || "gpt-realtime-2.1" } }),
          signal: ctl.signal,
        });
        if (!res.ok) return item("Health", "Voice", "fail", `token mint failed (${res.status}) — voice won't start`);
        return item("Health", "Voice", "ok", "realtime voice session mints cleanly");
      } finally {
        clearTimeout(t);
      }
    }),

    // ── Integrations ────────────────────────────────────────────────────
    guard("Integrations", "Google", async () => {
      const accts = await db
        .select({ email: googleAccounts.email, status: googleAccounts.status, lastSyncedAt: googleAccounts.lastSyncedAt })
        .from(googleAccounts);
      if (!accts.length) return item("Integrations", "Google", "info", "not connected — Calendar and Gmail are off");
      const broken = accts.filter((a) => a.status !== "connected");
      if (broken.length)
        return item("Integrations", "Google", "warn", `${broken.map((a) => a.email).join(", ")} needs re-auth (Settings → Integrations)`);
      const newest = accts.map((a) => ageHours(a.lastSyncedAt)).filter((x): x is number => x !== null).sort((a, b) => a - b)[0];
      const freshness = newest == null ? "not synced yet" : `last sync ${relTime(newest)}`;
      const stale = newest != null && newest > 26;
      return item("Integrations", "Google", stale ? "warn" : "ok", `${accts.length} account(s) connected — ${freshness}${stale ? " (stale — expected daily)" : ""}`);
    }),
    guard("Integrations", "PC helper", async () => {
      if (!helperConfigured()) return item("Integrations", "PC helper", "info", "not configured on the server");
      const last = await helperLastSeen();
      if (last == null) return item("Integrations", "PC helper", "info", "never checked in — daemon not installed/running");
      return last <= 120
        ? item("Integrations", "PC helper", "ok", `connected — checked in ${Math.round(last)}s ago`)
        : item("Integrations", "PC helper", "info", `offline — last seen ${relTime(last / 3600)} (PC asleep or daemon stopped)`);
    }),
    guard("Integrations", "Push notifications", async () =>
      pushConfigured()
        ? item("Integrations", "Push notifications", "ok", "VAPID keys present — can reach your phone")
        : item("Integrations", "Push notifications", "info", "no VAPID keys — push is off")
    ),
    // s08 - the self-edit bridge, the deploy hook and the council seats used
    // to be missing or "info" here, which is why Dave scored 100 while three
    // subsystems were down. They live in lib/selfcheck.ts now because
    // run_diagnostics runs the SAME three: two self-checks disagreeing with
    // each other is the bug that replaced. Spliced in below, after the
    // guarded probes, so one hanging GitHub call cannot sink the report.

    // ── Stale data ──────────────────────────────────────────────────────
    guard("Stale data", "Memory embeddings", async () => {
      if (!embeddingsConfigured()) return item("Stale data", "Memory embeddings", "info", "semantic search off (no OpenAI key)");
      const [row] = await db.execute(
        sql`SELECT count(*)::int AS n FROM memories WHERE embedding IS NULL AND active = true`
      ) as unknown as { n: number }[];
      const missing = Number(row?.n ?? 0);
      return missing > 0
        ? item("Stale data", "Memory embeddings", "warn", `${missing} active memories aren't embedded yet — they won't surface in semantic recall (the nightly reflect backfills 100/run)`)
        : item("Stale data", "Memory embeddings", "ok", "every active memory is embedded");
    }),
    guard("Stale data", "Automations", async () => {
      const due = await db
        .select({
          name: scheduledPrompts.name,
          cadence: scheduledPrompts.cadence,
          lastRunAt: scheduledPrompts.lastRunAt,
          createdAt: scheduledPrompts.createdAt,
        })
        .from(scheduledPrompts)
        .where(eq(scheduledPrompts.enabled, true));
      if (!due.length) return item("Stale data", "Automations", "info", "no standing automations enabled");
      // a.119: judged against each prompt's own cadence - a Sunday-only brief
      // is idle six days a week by design, and used to read here as stale.
      const now = new Date();
      const overdue = due.filter((p) => automationOverdue(p.cadence, p.lastRunAt, p.createdAt, now));
      return overdue.length
        ? item("Stale data", "Automations", "warn", `${overdue.length} enabled automation(s) missed their schedule: ${overdue.map((p) => p.name).join(", ")}`)
        : item("Stale data", "Automations", "ok", `${due.length} enabled and running on schedule`);
    }),
    guard("Stale data", "Outbox", async () => {
      const [row] = await db.execute(
        sql`SELECT count(*)::int AS n FROM outbox WHERE status = 'pending' AND created_at < now() - interval '24 hours'`
      ) as unknown as { n: number }[];
      const stuck = Number(row?.n ?? 0);
      return stuck > 0
        ? item("Stale data", "Outbox", "warn", `${stuck} message(s) waiting 24h+ for your approval on the Messages page`)
        : item("Stale data", "Outbox", "ok", "nothing stuck waiting to send");
    }),

    // ── Cost ────────────────────────────────────────────────────────────
    guard("Cost", "Spend", async () => {
      const s = await spendSummary();
      if (!s.configured)
        return item("Cost", "Spend", "info", "in-app spend dashboard not connected (needs an Anthropic admin key) — set hard billing caps at the OpenAI & Anthropic consoles, that's the real backstop");
      const today = s.totals.today;
      const avg = s.totals.last7 / 7;
      if (avg > 0 && today > Math.max(avg * 3, 1))
        return item("Cost", "Spend", "warn", `today's spend $${today.toFixed(2)} is well above the 7-day average of $${avg.toFixed(2)}/day — worth a look`);
      return item("Cost", "Spend", "ok", `today $${today.toFixed(2)}, 7-day avg $${avg.toFixed(2)}/day — normal`);
    }),

    // ── Config ──────────────────────────────────────────────────────────
    guard("Config", "Texting", async () =>
      /5555550100/.test(OWNER_SMS_GATEWAY)
        ? item("Config", "Texting", "info", "SMS goes to a placeholder number — texts to your phone silently no-op until you set your real number/carrier (push still works)")
        : item("Config", "Texting", "ok", "SMS gateway is set to a real address")
    ),
    guard("Config", "Automation autopilot", async () =>
      process.env.ATLAS_AUTOPILOT === "on"
        ? item("Config", "Automation autopilot", "info", "ON — automations may act (calendar/PC/code) without asking")
        : item("Config", "Automation autopilot", "ok", "off — automations propose, you approve")
    ),
  ];

  // Started first so the GitHub round-trip overlaps the DB probes, awaited
  // after them. Guarded as a group: if it throws in a way its own catch did
  // not model, Dave still reports everything else rather than nothing.
  const selfPromise = runSelfChecks().catch((err): SelfCheck[] => [
      {
        id: "self-edit",
        label: "Self-edit bridge",
        status: "info",
        detail:
          "couldn't check: " +
          (err instanceof Error ? err.message.slice(0, 120) : "error"),
      },
  ]);

  const base = await Promise.all(checks);
  const self = await selfPromise;

  const items = [
    ...base,
    ...self.map((c) =>
      item(
        "Integrations",
        c.label,
        c.status,
        c.fix ? `${c.detail} — ${c.fix}` : c.detail
      )
    ),
  ];

  const fails = items.filter((i) => i.status === "fail").length;
  const warns = items.filter((i) => i.status === "warn").length;
  const verdict = fails ? "problems" : warns ? "attention" : "all-clear";
  const score = Math.max(0, 100 - fails * 25 - warns * 8);
  const summary =
    verdict === "all-clear"
      ? `All clear — ${items.length} checks passed. Nothing needs your attention.`
      : fails
        ? `${fails} problem${fails === 1 ? "" : "s"} and ${warns} thing${warns === 1 ? "" : "s"} to look at.`
        : `${warns} thing${warns === 1 ? "" : "s"} worth a look — nothing broken.`;

  return { at: new Date().toISOString(), version: pkg.version, verdict, score, summary, items };
}
