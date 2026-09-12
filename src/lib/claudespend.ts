import { db } from "@/db";
import { sql } from "drizzle-orm";

/**
 * a.79 - the Claude spend counter. The Owner asked to see how much Claude they are
 * using and how close they are to needing a refill.
 *
 * WHERE THE NUMBERS COME FROM. Anthropic's Admin API: the cost report
 * (CENTS, per day, per model - converted to USD in foldCost, see the units
 * note there) and the messages usage report (tokens, per day, per model). Both need an ADMIN key, which only an org owner can mint
 * at console.anthropic.com -> Settings -> Admin keys; it lives in the
 * environment as ANTHROPIC_ADMIN_KEY and is never sent to the browser. With
 * no key the page says so and shows nothing invented.
 *
 * WHAT THE API DOES NOT KNOW. The prepaid credit BALANCE. Anthropic exposes
 * spend, not what is left, so the refill date is a projection: the Owner types the
 * balance they see in the console once, ATLAS stores it with a timestamp, and
 * from then on remaining = balance - spend since that timestamp, and days
 * left = remaining / the last seven days' average daily burn. The page says
 * which day the balance was last entered, because a projection from a stale
 * anchor is the kind of number that becomes a lie on a schedule.
 *
 * Both reports are cached for ten minutes per instance. Anthropic asks for
 * at most a poll a minute and the data is ~5 minutes fresh anyway.
 */

export const ADMIN_BASE = "https://api.anthropic.com";
export const CACHE_MS = 10 * 60 * 1000;

export function spendConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_ADMIN_KEY);
}

export interface DayCost {
  date: string; // YYYY-MM-DD
  usd: number;
  byModel: Record<string, number>;
}
export interface DayTokens {
  date: string;
  model: string;
  uncached: number;
  cached: number;
  cacheCreate: number;
  output: number;
}

/**
 * THE SHAPE, WRITTEN DOWN FROM ANTHROPIC'S REFERENCE RATHER THAN ASSUMED.
 * a.79 read `data[]` as flat rows each carrying a `date` and an `amount_usd`.
 * That is not what either report returns, so every fold produced nothing and
 * the panel read $0.00 with no error for three sessions. What comes back is a
 * DAY BUCKET with a nested `results[]`:
 *
 *   GET /v1/organizations/cost_report
 *   { data: [ { starting_at, ending_at,
 *               results: [ { amount: "123.78912", currency, description,
 *                            model, cost_type, token_type } ] } ] }
 *
 *   GET /v1/organizations/usage_report/messages
 *   { data: [ { starting_at, ending_at,
 *               results: [ { uncached_input_tokens, cache_read_input_tokens,
 *                            output_tokens, model,
 *                            cache_creation: { ephemeral_5m_input_tokens,
 *                                              ephemeral_1h_input_tokens } } ] } ] }
 *
 * The day therefore comes from the BUCKET's `starting_at`; the numbers come
 * from the elements of `results[]`. The flat-row field names a.79 expected are
 * still accepted below, because accepting a shape costs nothing and refusing
 * one costs a release — but the bucket shape is the one that is real.
 *
 * UNITS. `amount` is in CENTS even though the row's `currency` reads "USD".
 * a.83 believed it was dollars and the panel read ~100x the Console. See the
 * evidence written down at the conversion in foldCost.
 */
interface CostResult {
  model?: string | null;
  description?: string | null;
  amount?: string | number | null;
  amount_usd?: string | number | null;
  currency?: string | null;
}
interface UsageResult {
  model?: string | null;
  uncached_input_tokens?: number;
  cache_read_input_tokens?: number;
  cached_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number } | null;
  cache_creation_input_tokens?: number;
  output_tokens?: number;
}
type Dated<T> = T & { date: string };

/**
 * Pure: unwrap `data[]` into dated rows. A bucket contributes one row per
 * element of its `results[]`, stamped with the bucket's day. An element that
 * is already a flat dated row passes through unchanged, so this is safe
 * against either shape. Exported for test.
 */
export function flattenBuckets<T>(data: unknown[]): Dated<T>[] {
  const out: Dated<T>[] = [];
  for (const entry of data) {
    if (!entry || typeof entry !== "object") continue;
    const b = entry as { starting_at?: string; date?: string; results?: unknown };
    const date = String(b.starting_at ?? b.date ?? "").slice(0, 10);
    if (!date) continue;
    if (Array.isArray(b.results)) {
      for (const r of b.results) {
        if (!r || typeof r !== "object") continue;
        out.push({ ...(r as T), date });
      }
    } else {
      out.push({ ...(entry as T), date });
    }
  }
  return out;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Cache-creation tokens arrive as an object of two ephemeral buckets. */
function cacheCreationTokens(r: UsageResult): number {
  if (typeof r.cache_creation_input_tokens === "number") return r.cache_creation_input_tokens;
  const c = r.cache_creation;
  if (c && typeof c === "object") return num(c.ephemeral_5m_input_tokens) + num(c.ephemeral_1h_input_tokens);
  return 0;
}

/** Pure: fold raw cost rows into one entry per day. Exported for test. */
export function foldCost(rows: Dated<CostResult>[]): DayCost[] {
  const days = new Map<string, DayCost>();
  for (const r of rows) {
    const date = String(r.date ?? "").slice(0, 10);
    if (!date) continue;
    // A row with NO recognised amount field is not a zero-dollar day, it is a
    // row this code does not understand. Skipping it rather than folding it as
    // 0 is what lets "answered but understood nothing" be detectable below.
    // UNITS (a.84): `amount` is in CENTS - hundredths of a dollar - even
    // though its `currency` reads "USD". Pinned on 2026-08-22 three
    // independent ways: the Console's own month-to-date total (a two-digit
    // dollar figure, against the 100x number this fold produced while it believed dollars);
    // the published rate card (the real 2026-08-05 row, "5.9566" against
    // 29,783 uncached Sonnet 5 input tokens, is exactly Sonnet 5's $2/M -
    // in cents); and an independent Console read the next session. The flat a.79
    // field `amount_usd` never existed in a real response and stays whole
    // dollars for backwards compatibility.
    let usd: number;
    if (r.amount !== undefined && r.amount !== null) {
      const cents = typeof r.amount === "number" ? r.amount : Number(r.amount);
      if (!Number.isFinite(cents)) continue;
      usd = cents / 100;
    } else if (r.amount_usd !== undefined && r.amount_usd !== null) {
      const dollars = typeof r.amount_usd === "number" ? r.amount_usd : Number(r.amount_usd);
      if (!Number.isFinite(dollars)) continue;
      usd = dollars;
    } else {
      continue;
    }
    const model = r.model || (r.description ? r.description.replace(/ - Token Usage$/i, "") : "other");
    const d = days.get(date) ?? { date, usd: 0, byModel: {} };
    d.usd += usd;
    d.byModel[model] = (d.byModel[model] ?? 0) + usd;
    days.set(date, d);
  }
  return [...days.values()]
    .map((d) => ({ ...d, usd: round2(d.usd), byModel: Object.fromEntries(Object.entries(d.byModel).map(([k, v]) => [k, round2(v)])) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Pure: fold raw usage rows into per-day-per-model token counts. */
export function foldUsage(rows: Dated<UsageResult>[]): DayTokens[] {
  const out = new Map<string, DayTokens>();
  for (const r of rows) {
    const date = String(r.date ?? "").slice(0, 10);
    if (!date) continue;
    // Same rule as foldCost: a row carrying none of the token fields this code
    // knows about is unrecognised, not empty.
    const understood =
      r.uncached_input_tokens !== undefined ||
      r.output_tokens !== undefined ||
      r.cache_read_input_tokens !== undefined ||
      r.cached_input_tokens !== undefined ||
      r.cache_creation !== undefined ||
      r.cache_creation_input_tokens !== undefined;
    if (!understood) continue;
    const model = r.model || "unknown";
    const k = `${date}|${model}`;
    const d = out.get(k) ?? { date, model, uncached: 0, cached: 0, cacheCreate: 0, output: 0 };
    d.uncached += num(r.uncached_input_tokens);
    d.cached += num(r.cache_read_input_tokens ?? r.cached_input_tokens);
    d.cacheCreate += cacheCreationTokens(r);
    d.output += num(r.output_tokens);
    out.set(k, d);
  }
  return [...out.values()].sort((a, b) => a.date.localeCompare(b.date) || a.model.localeCompare(b.model));
}

export interface Projection {
  balanceUsd: number;
  asOf: string;
  spentSince: number;
  remaining: number;
  dailyBurn7d: number;
  daysLeft: number | null;
  refillDate: string | null;
}

/**
 * Pure: the refill projection. `days` is the daily cost series (any order),
 * `now` is injectable for tests. Spend on the anchor day itself counts from
 * the anchor's timestamp forward, so a balance typed at 9 PM is not charged
 * for that morning: the day's spend is pro-rated by the fraction of the day
 * after the anchor. That is an approximation, and it is stated as one.
 */
export function project(
  balanceUsd: number,
  asOf: string,
  days: DayCost[],
  now: Date = new Date()
): Projection {
  const anchor = new Date(asOf);
  const anchorDay = anchor.toISOString().slice(0, 10);
  const fracAfter = 1 - (anchor.getUTCHours() * 3600 + anchor.getUTCMinutes() * 60) / 86400;
  let spentSince = 0;
  for (const d of days) {
    if (d.date > anchorDay) spentSince += d.usd;
    else if (d.date === anchorDay) spentSince += d.usd * fracAfter;
  }
  const remaining = round2(balanceUsd - spentSince);
  const today = now.toISOString().slice(0, 10);
  const last7 = days.filter((d) => d.date < today).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 7);
  const dailyBurn7d = last7.length ? round2(last7.reduce((a, d) => a + d.usd, 0) / last7.length) : 0;
  const daysLeft = dailyBurn7d > 0 ? Math.max(0, Math.floor(remaining / dailyBurn7d)) : null;
  const refillDate =
    daysLeft === null ? null : new Date(now.getTime() + daysLeft * 86400000).toISOString().slice(0, 10);
  return { balanceUsd, asOf, spentSince: round2(spentSince), remaining, dailyBurn7d, daysLeft, refillDate };
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

// ── Anthropic Admin API ────────────────────────────────────────────────

async function adminGet(path: string, params: Record<string, string | string[]>): Promise<unknown[]> {
  const key = process.env.ANTHROPIC_ADMIN_KEY;
  if (!key) throw new Error("ANTHROPIC_ADMIN_KEY is not set");
  const rows: unknown[] = [];
  let page: string | null = null;
  for (let i = 0; i < 10; i++) {
    const u = new URL(ADMIN_BASE + path);
    for (const [k, v] of Object.entries(params)) {
      if (Array.isArray(v)) v.forEach((x) => u.searchParams.append(k, x));
      else u.searchParams.set(k, v);
    }
    if (page) u.searchParams.set("page", page);
    const r = await fetch(u, {
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
      cache: "no-store",
    });
    if (!r.ok) throw new Error(`admin api ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j = (await r.json()) as { data?: unknown[]; has_more?: boolean; next_page?: string | null };
    rows.push(...(j.data ?? []));
    if (!j.has_more || !j.next_page) break;
    page = j.next_page;
  }
  return rows;
}

function isoDayStart(d: Date) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
}

/**
 * What one report call actually did, in numbers rather than in silence.
 * `buckets` is what came back, `rows` is what unwrapping found inside them,
 * `parsed` is what the fold understood. rows > 0 with parsed === 0 is the
 * exact failure a.79 shipped, and it is the state that now has a name.
 */
export interface ReportDiag {
  report: string;
  buckets: number;
  rows: number;
  parsed: number;
  sample: string | null;
}

function diagnose(report: string, data: unknown[], rows: unknown[], parsed: number): ReportDiag {
  return {
    report,
    buckets: data.length,
    rows: rows.length,
    parsed,
    sample: rows.length ? JSON.stringify(rows[0]).slice(0, 300) : null,
  };
}

/** True when the API answered and this code understood none of what it said. */
export function shapeBroken(d: ReportDiag): boolean {
  return d.rows > 0 && d.parsed === 0;
}

export interface CostFetch { days: DayCost[]; diag: ReportDiag }
export interface UsageFetch { tokens: DayTokens[]; diag: ReportDiag }

let costCache: { at: number; days: number; value: CostFetch } | null = null;
let usageCache: { at: number; days: number; value: UsageFetch } | null = null;

export async function fetchCost(days = 30): Promise<CostFetch> {
  if (costCache && costCache.days === days && Date.now() - costCache.at < CACHE_MS) return costCache.value;
  const now = new Date();
  const start = new Date(now.getTime() - (days - 1) * 86400000);
  const data = await adminGet("/v1/organizations/cost_report", {
    starting_at: isoDayStart(start),
    ending_at: new Date(now.getTime() + 86400000).toISOString(),
    "group_by[]": ["description"],
    limit: "31",
  });
  const rows = flattenBuckets<CostResult>(data);
  const folded = foldCost(rows);
  const value: CostFetch = { days: folded, diag: diagnose("cost_report", data, rows, folded.length) };
  costCache = { at: Date.now(), days, value };
  return value;
}

export async function fetchUsage(days = 30): Promise<UsageFetch> {
  if (usageCache && usageCache.days === days && Date.now() - usageCache.at < CACHE_MS) return usageCache.value;
  const now = new Date();
  const start = new Date(now.getTime() - (days - 1) * 86400000);
  const data = await adminGet("/v1/organizations/usage_report/messages", {
    starting_at: isoDayStart(start),
    ending_at: new Date(now.getTime() + 86400000).toISOString(),
    bucket_width: "1d",
    "group_by[]": ["model"],
    limit: "31",
  });
  const rows = flattenBuckets<UsageResult>(data);
  const folded = foldUsage(rows);
  const value: UsageFetch = { tokens: folded, diag: diagnose("usage_report/messages", data, rows, folded.length) };
  usageCache = { at: Date.now(), days, value };
  return value;
}

// ── the balance anchor ─────────────────────────────────────────────────

let schemaReady: Promise<boolean> | null = null;
function ensureSchema(): Promise<boolean> {
  if (!schemaReady) {
    schemaReady = (async () => {
      try {
        await db.execute(sql`CREATE TABLE IF NOT EXISTS claude_balance (
          id serial PRIMARY KEY,
          usd numeric(12,2) NOT NULL,
          as_of timestamptz NOT NULL DEFAULT now()
        )`);
        return true;
      } catch (err) {
        console.error("claudespend: schema bootstrap failed", err);
        schemaReady = null;
        return false;
      }
    })();
  }
  return schemaReady;
}

export async function setBalance(usd: number): Promise<void> {
  if (!Number.isFinite(usd) || usd < 0 || usd > 1_000_000) throw new Error("balance out of range");
  if (!(await ensureSchema())) throw new Error("balance table unavailable");
  await db.execute(sql`INSERT INTO claude_balance (usd) VALUES (${round2(usd)})`);
}

export async function getBalance(): Promise<{ usd: number; asOf: string } | null> {
  if (!(await ensureSchema())) return null;
  const rows = (await db.execute(
    sql`SELECT usd, as_of FROM claude_balance ORDER BY as_of DESC LIMIT 1`
  )) as unknown as { usd: string | number; as_of: string | Date }[];
  if (!rows.length) return null;
  return { usd: Number(rows[0].usd), asOf: new Date(rows[0].as_of).toISOString() };
}

export interface SpendSummary {
  configured: boolean;
  error?: string;
  /** Per-report counts. Present whenever the key is set and the calls returned. */
  diagnostics?: ReportDiag[];
  days: DayCost[];
  tokens: DayTokens[];
  totals: { today: number; last7: number; last30: number; tokensOut30: number; tokensIn30: number; cacheHit30: number | null };
  balance: { usd: number; asOf: string } | null;
  projection: Projection | null;
  at: string;
}

export async function spendSummary(): Promise<SpendSummary> {
  const at = new Date().toISOString();
  const balance = await getBalance().catch(() => null);
  if (!spendConfigured()) {
    return {
      configured: false, days: [], tokens: [],
      totals: { today: 0, last7: 0, last30: 0, tokensOut30: 0, tokensIn30: 0, cacheHit30: null },
      balance, projection: null, at,
    };
  }
  try {
    const [cost, usage] = await Promise.all([fetchCost(30), fetchUsage(30)]);
    const days = cost.days;
    const tokens = usage.tokens;
    const diagnostics = [cost.diag, usage.diag];
    const broken = diagnostics.filter(shapeBroken);
    const today = at.slice(0, 10);
    const sum = (ds: DayCost[]) => round2(ds.reduce((a, d) => a + d.usd, 0));
    const last7 = days.filter((d) => d.date > new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10));
    const tIn = tokens.reduce((a, t) => a + t.uncached + t.cached + t.cacheCreate, 0);
    const tCached = tokens.reduce((a, t) => a + t.cached, 0);
    return {
      configured: true,
      // A 200 that folded to nothing used to look exactly like an idle account.
      // It says so now, and carries the first row it could not read.
      error: broken.length
        ? `the Admin API answered but this build understood none of it - ${broken
            .map((d) => `${d.report}: ${d.rows} rows, 0 parsed; first row ${d.sample}`)
            .join(" | ")}`
        : undefined,
      diagnostics,
      days, tokens,
      totals: {
        today: sum(days.filter((d) => d.date === today)),
        last7: sum(last7),
        last30: sum(days),
        tokensOut30: tokens.reduce((a, t) => a + t.output, 0),
        tokensIn30: tIn,
        cacheHit30: tIn > 0 ? Math.round((tCached / tIn) * 1000) / 10 : null,
      },
      balance,
      projection: balance ? project(balance.usd, balance.asOf, days) : null,
      at,
    };
  } catch (err) {
    return {
      configured: true, error: err instanceof Error ? err.message : "admin api failed",
      days: [], tokens: [],
      totals: { today: 0, last7: 0, last30: 0, tokensOut30: 0, tokensIn30: 0, cacheHit30: null },
      balance, projection: null, at,
    };
  }
}
