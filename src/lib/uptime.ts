import { db } from "@/db";
import { sql } from "drizzle-orm";
import { SITES, ATLAS_ORIGIN } from "./sites";
import { pushAll } from "./push";
import { queueMessage, OWNER_SMS_GATEWAY } from "./messaging";

/**
 * a.78 - ATLAS's own uptime monitor. The Owner asked for "an UptimeRobot feature in
 * ATLAS": the three live sites watched on a cadence, history kept, incidents
 * recorded, and a message when something goes down or comes back.
 *
 * WHERE THE CADENCE COMES FROM. Vercel Hobby caps cron at once a day, so a
 * five-minute check cannot be ATLAS's own cron. The external pinger already
 * hits /api/beat every five minutes (S27, verified in s46 by three sync
 * timestamps). That heartbeat now also runs these checks - the pinger is
 * the clock, ATLAS is the monitor. The probes are guarded so a burst of beats
 * (or a curious browser) cannot turn into a burst of probes: if a check ran
 * inside the last MIN_GAP_MS it is skipped, decided from the database and
 * not from module state, because every Vercel instance has its own module
 * state and the a.71 calendar guard already learned that lesson.
 *
 * WHAT COUNTS AS UP. The front door answering at all, below 500, inside
 * TIMEOUT_MS. Orion's / is a 302 to /login by design and ATLAS's own /login is
 * a 200; a redirect or an auth refusal means the edge is alive, which is the
 * question. Acme additionally has /api/health (a.61/B4): if that answers
 * but not with ok:true, the door is open and the building has no power, and
 * that is DOWN.
 *
 * WHEN THE OWNER HEARS ABOUT IT. A transition, never a state: the first check that
 * fails after a pass opens an incident and sends one message; the first
 * check that passes after a fail closes it and sends one message. A site
 * that is down for an hour costs the Owner two texts, not twelve. A single failed
 * probe is retried once before it counts, so one slow response from a
 * middlebox is not an incident (s45's lesson: a repeated failure at a
 * suspiciously constant duration is your own plumbing).
 *
 * Alerts go out on both channels ATLAS has for the Owner themselves: web push (S10,
 * zero subscribers until the iPhone enrols) and the SMS gateway, which is
 * the one that works today. Neither alert failing can fail the check.
 */

export const MIN_GAP_MS = 4 * 60 * 1000;
export const TIMEOUT_MS = 9000;

export interface ProbeResult {
  site: string;
  ok: boolean;
  status: number | null;
  ms: number;
  note: string;
}

let schemaReady: Promise<boolean> | null = null;
export function ensureUptimeSchema(): Promise<boolean> {
  if (!schemaReady) {
    schemaReady = (async () => {
      try {
        await db.execute(sql`CREATE TABLE IF NOT EXISTS uptime_checks (
          id serial PRIMARY KEY,
          site text NOT NULL,
          ok boolean NOT NULL,
          status int,
          ms int NOT NULL,
          note text NOT NULL DEFAULT '',
          checked_at timestamptz NOT NULL DEFAULT now()
        )`);
        await db.execute(
          sql`CREATE INDEX IF NOT EXISTS uptime_checks_site_at ON uptime_checks (site, checked_at DESC)`
        );
        await db.execute(sql`CREATE TABLE IF NOT EXISTS uptime_incidents (
          id serial PRIMARY KEY,
          site text NOT NULL,
          started_at timestamptz NOT NULL DEFAULT now(),
          ended_at timestamptz,
          cause text NOT NULL DEFAULT '',
          alerted boolean NOT NULL DEFAULT false
        )`);
        return true;
      } catch (err) {
        console.error("uptime: schema bootstrap failed", err);
        schemaReady = null;
        return false;
      }
    })();
  }
  return schemaReady;
}

/**
 * Pure: decide the verdict for one response. Exported so the rule can be
 * asserted without a network.
 */
export function judge(
  site: string,
  status: number | null,
  ms: number,
  health: { ok?: unknown } | null
): { ok: boolean; note: string } {
  if (status === null) return { ok: false, note: "no response" };
  if (ms > TIMEOUT_MS) return { ok: false, note: `timed out after ${ms} ms` };
  if (status >= 500) return { ok: false, note: `HTTP ${status}` };
  if (health !== null && health.ok !== true)
    return { ok: false, note: `${site} /api/health not ok` };
  return { ok: true, note: `HTTP ${status}` };
}

async function timedFetch(url: string): Promise<{ status: number | null; ms: number; body: string }> {
  const t0 = Date.now();
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, {
      redirect: "manual",
      cache: "no-store",
      signal: ctl.signal,
      headers: { "user-agent": `ATLAS-uptime/1 (+${ATLAS_ORIGIN})` },
    });
    const body = await r.text().catch(() => "");
    return { status: r.status, ms: Date.now() - t0, body };
  } catch {
    return { status: null, ms: Date.now() - t0, body: "" };
  } finally {
    clearTimeout(t);
  }
}

export async function probe(site: string): Promise<ProbeResult> {
  const def = SITES[site];
  const front = await timedFetch(def.origin + def.path);
  let health: { ok?: unknown } | null = null;
  if (front.status !== null && def.api?.length) {
    const h = await timedFetch(def.origin + def.api[0]);
    try {
      health = h.status !== null && h.status < 500 ? (JSON.parse(h.body) as { ok?: unknown }) : { ok: false };
    } catch {
      health = { ok: false };
    }
  }
  const v = judge(site, front.status, front.ms, health);
  return { site, ok: v.ok, status: front.status, ms: front.ms, note: v.note };
}

/** Probe, and if it failed, probe once more before believing it. */
export async function probeTwice(site: string): Promise<ProbeResult> {
  const first = await probe(site);
  if (first.ok) return first;
  const second = await probe(site);
  return second.ok ? second : { ...second, note: `${first.note}; retry: ${second.note}` };
}

async function lastVerdict(site: string): Promise<boolean | null> {
  const rows = (await db.execute(
    sql`SELECT ok FROM uptime_checks WHERE site = ${site} ORDER BY checked_at DESC LIMIT 1`
  )) as unknown as { ok: boolean }[];
  return rows.length ? rows[0].ok : null;
}

async function lastCheckAge(): Promise<number | null> {
  const rows = (await db.execute(
    sql`SELECT extract(epoch from (now() - max(checked_at))) * 1000 AS age FROM uptime_checks`
  )) as unknown as { age: number | string | null }[];
  const age = rows[0]?.age;
  return age === null || age === undefined ? null : Number(age);
}

async function alert(title: string, body: string) {
  try {
    await pushAll(title, body, "/status");
  } catch (err) {
    console.warn("uptime: push failed", err);
  }
  try {
    await queueMessage({
      transport: "sms-gateway",
      to: OWNER_SMS_GATEWAY,
      body: `${title} - ${body}`,
      source: "pulse",
    });
  } catch (err) {
    console.warn("uptime: sms failed", err);
  }
}

export interface RunSummary {
  skipped: boolean;
  results: ProbeResult[];
  transitions: { site: string; to: "down" | "up" }[];
  at: string;
}

/**
 * Run one round of checks across every site, record them, open or close
 * incidents on transitions, and alert on those transitions. `force` skips
 * the cadence guard (the Status page's "check now" button).
 */
export async function runUptimeChecks(force = false): Promise<RunSummary> {
  const at = new Date().toISOString();
  if (!(await ensureUptimeSchema())) return { skipped: true, results: [], transitions: [], at };
  if (!force) {
    const age = await lastCheckAge();
    if (age !== null && age < MIN_GAP_MS) return { skipped: true, results: [], transitions: [], at };
  }
  const sites = Object.keys(SITES);
  const results = await Promise.all(sites.map((s) => probeTwice(s)));
  const transitions: RunSummary["transitions"] = [];
  for (const r of results) {
    const prev = await lastVerdict(r.site);
    await db.execute(
      sql`INSERT INTO uptime_checks (site, ok, status, ms, note) VALUES (${r.site}, ${r.ok}, ${r.status}, ${r.ms}, ${r.note})`
    );
    if (prev === null || prev === r.ok) continue;
    const origin = SITES[r.site].origin.replace(/^https?:\/\//, "");
    if (!r.ok) {
      await db.execute(
        sql`INSERT INTO uptime_incidents (site, cause, alerted) VALUES (${r.site}, ${r.note}, true)`
      );
      transitions.push({ site: r.site, to: "down" });
      await alert(`${origin} is DOWN`, `${r.note} (${r.ms} ms). ATLAS will text again when it recovers.`);
    } else {
      const open = (await db.execute(
        sql`UPDATE uptime_incidents SET ended_at = now() WHERE site = ${r.site} AND ended_at IS NULL RETURNING started_at`
      )) as unknown as { started_at: string | Date }[];
      transitions.push({ site: r.site, to: "up" });
      const since = open[0]?.started_at ? new Date(open[0].started_at) : null;
      const mins = since ? Math.max(1, Math.round((Date.now() - since.getTime()) / 60000)) : null;
      await alert(`${origin} is back`, mins ? `Recovered after ${mins} min (${r.ms} ms).` : `Recovered (${r.ms} ms).`);
    }
  }
  return { skipped: false, results, transitions, at };
}

export interface SiteSummary {
  site: string;
  origin: string;
  last: { ok: boolean; status: number | null; ms: number; note: string; at: string } | null;
  uptime24h: number | null;
  uptime7d: number | null;
  uptime30d: number | null;
  avgMs24h: number | null;
  p95Ms24h: number | null;
  recent: { ok: boolean; ms: number; at: string }[];
  openIncident: { startedAt: string; cause: string } | null;
}

/** Pure: uptime percentage from a list of verdicts, to two decimals. */
export function uptimePct(oks: boolean[]): number | null {
  if (!oks.length) return null;
  const up = oks.filter(Boolean).length;
  return Math.round((up / oks.length) * 10000) / 100;
}

/** Pure: p-th percentile of a list, nearest-rank. */
export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

export async function uptimeSummary(): Promise<{
  sites: SiteSummary[];
  incidents: { site: string; startedAt: string; endedAt: string | null; cause: string }[];
  checks: number;
  lastRun: string | null;
}> {
  if (!(await ensureUptimeSchema())) return { sites: [], incidents: [], checks: 0, lastRun: null };
  const sites: SiteSummary[] = [];
  let lastRun: string | null = null;
  let checks = 0;
  for (const [site, def] of Object.entries(SITES)) {
    const rows = (await db.execute(
      sql`SELECT ok, status, ms, note, checked_at FROM uptime_checks WHERE site = ${site} AND checked_at > now() - interval '30 days' ORDER BY checked_at DESC`
    )) as unknown as { ok: boolean; status: number | null; ms: number; note: string; checked_at: string | Date }[];
    checks += rows.length;
    const iso = (d: string | Date) => new Date(d).toISOString();
    const now = Date.now();
    const within = (h: number) => rows.filter((r) => now - new Date(r.checked_at).getTime() < h * 3600 * 1000);
    const d1 = within(24);
    const ms24 = d1.filter((r) => r.ok).map((r) => r.ms);
    const last = rows[0]
      ? { ok: rows[0].ok, status: rows[0].status, ms: rows[0].ms, note: rows[0].note, at: iso(rows[0].checked_at) }
      : null;
    if (last && (!lastRun || last.at > lastRun)) lastRun = last.at;
    const open = (await db.execute(
      sql`SELECT started_at, cause FROM uptime_incidents WHERE site = ${site} AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1`
    )) as unknown as { started_at: string | Date; cause: string }[];
    sites.push({
      site,
      origin: def.origin,
      last,
      uptime24h: uptimePct(d1.map((r) => r.ok)),
      uptime7d: uptimePct(within(24 * 7).map((r) => r.ok)),
      uptime30d: uptimePct(rows.map((r) => r.ok)),
      avgMs24h: ms24.length ? Math.round(ms24.reduce((a, b) => a + b, 0) / ms24.length) : null,
      p95Ms24h: percentile(ms24, 95),
      recent: rows.slice(0, 72).reverse().map((r) => ({ ok: r.ok, ms: r.ms, at: iso(r.checked_at) })),
      openIncident: open[0] ? { startedAt: iso(open[0].started_at), cause: open[0].cause } : null,
    });
  }
  const inc = (await db.execute(
    sql`SELECT site, started_at, ended_at, cause FROM uptime_incidents ORDER BY started_at DESC LIMIT 30`
  )) as unknown as { site: string; started_at: string | Date; ended_at: string | Date | null; cause: string }[];
  return {
    sites,
    incidents: inc.map((i) => ({
      site: i.site,
      startedAt: new Date(i.started_at).toISOString(),
      endedAt: i.ended_at ? new Date(i.ended_at).toISOString() : null,
      cause: i.cause,
    })),
    checks,
    lastRun,
  };
}
