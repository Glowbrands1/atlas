import { TOKEN_PRICES, CHECKED_ON, type TokenPrice } from "./pricing";

/**
 * a.68 - the Money tab, from one source instead of two.
 *
 * the Owner: "the money tab is not updated consistently. Gemini is no longer free
 * but costs money, ElevenLabs is not just tokens but monthly as well, and
 * there may be more."
 *
 * All three were true, and the cause was structural rather than clerical.
 * pricing.ts already held a careful, sourced, dated price table - and the
 * Money tab did not read it. Settings carried its OWN hard-coded DEFAULT_SUBS
 * list, so the two drifted:
 *
 *   - **Gemini, xAI, DeepSeek and Mistral had no money row at all.** The only
 *     Google row said plan "Free", price 0 - true of Calendar and Gmail and
 *     false of the Gemini API, and those were the same row.
 *   - ElevenLabs was listed with a hard-coded credit figure and renewal
 *     date, and both had drifted from what the live API reported. Its own
 *     live bar sat directly underneath contradicting it.
 *   - Vercel said "two scheduled jobs maximum, 60 seconds per request". Hobby
 *     allows 100 cron jobs (once a day each) and functions run 300s on Fluid
 *     compute - a.63 raised /api/checkup to exactly that and it works.
 *
 * So the rows live here, derived from the price table where a price exists,
 * and the test file asserts that **every provider ATLAS can bill against has a
 * row**. That is the part that stops this rotting again: adding a seventh
 * brain without telling the money tab now fails the build.
 *
 * What this cannot do is fetch prices. No vendor publishes a pricing API, so
 * these are read by hand - which is why every entry carries the day it was
 * read and the tab shows how old that is.
 */

export type MoneyKind = "subscription" | "metered" | "free";

export interface MoneyRow {
  id: string;
  service: string;
  plan: string;
  /** Dollars per cycle. null = metered by use. 0 = genuinely free. */
  price: number | null;
  cycle: string;
  /** Only for fixed subscriptions, and empty when a live figure is better. */
  renews: string;
  gets: string;
  kind: MoneyKind;
  /** Key into TOKEN_PRICES, when this row bills per token. */
  priceKey?: string;
  /** Attach the live ElevenLabs balance under this row. */
  live?: "elevenlabs";
  console?: string;
}

export const MONEY_ROWS: MoneyRow[] = [
  {
    id: "elevenlabs",
    service: "ElevenLabs",
    plan: "Creator",
    price: 22,
    cycle: "month",
    // Deliberately blank: the renewal date is read live below the row. A
    // literal here was wrong by a day for six releases.
    renews: "",
    gets: "Her actual designed voice, and the only fixed monthly floor ATLAS has. The credit allowance is the plan grant plus any pay-as-you-go credit, so it is not a constant - the live figure under this row is the real one. $0.18 a minute over the allowance IF top-up is on; when it is off she goes silent at zero instead of spilling into a bill.",
    kind: "subscription",
    live: "elevenlabs",
    console: "https://elevenlabs.io/app/usage",
  },
  {
    id: "anthropic",
    service: "Anthropic",
    plan: "Pay as you go",
    price: null,
    cycle: "metered",
    renews: "",
    gets: "Claude - ATLAS's primary brain, every ElevenLabs voice turn, and the only seat that can use tools. The expensive one on purpose: it is the one that has to be right.",
    kind: "metered",
    priceKey: "anthropic",
    console: "https://console.anthropic.com",
  },
  {
    id: "openai",
    service: "OpenAI",
    plan: "Pay as you go",
    price: null,
    cycle: "metered",
    renews: "",
    gets: "Realtime voice, Whisper transcription, TTS and a council seat. Four things lean on this one balance, and realtime audio is the bulk of it at $64 per 1M output tokens.",
    kind: "metered",
    priceKey: "openai",
    console: "https://platform.openai.com/usage",
  },
  {
    // the Owner's example, and the row that did not exist. Google appeared once, as
    // "Free" - true of Calendar and Gmail, false of this.
    id: "gemini",
    service: "Google Gemini API",
    plan: "Pay as you go",
    price: null,
    cycle: "metered",
    renews: "",
    gets: "A council seat, and voice transcription. NOT free: AI Studio has a free tier but ATLAS runs on a billed key - the s39 outage was that free quota running out. The current rate is promotional and doubles on 2027-01-01.",
    kind: "metered",
    priceKey: "gemini",
    console: "https://aistudio.google.com",
  },
  {
    id: "xai",
    service: "xAI",
    plan: "Pay as you go",
    price: null,
    cycle: "metered",
    renews: "",
    gets: "A council seat (Grok). Higher rates apply above 200k context.",
    kind: "metered",
    priceKey: "xai",
    console: "https://console.x.ai",
  },
  {
    id: "deepseek",
    service: "DeepSeek",
    plan: "Pay as you go",
    price: null,
    cycle: "metered",
    renews: "",
    gets: "A council seat. The listed rate is off-peak; peak hours are double. Cheapest cached input of any seat.",
    kind: "metered",
    priceKey: "deepseek",
    console: "https://platform.deepseek.com",
  },
  {
    id: "mistral",
    service: "Mistral",
    plan: "Pay as you go",
    price: null,
    cycle: "metered",
    renews: "",
    gets: "A council seat.",
    kind: "metered",
    priceKey: "mistral",
    console: "https://console.mistral.ai",
  },
  // a.114 - the four new seats.
  {
    id: "groq",
    service: "Groq",
    plan: "Free plan",
    price: null,
    cycle: "metered",
    renews: "",
    gets: "A council seat running Meta's open Llama. The free plan has per-minute and per-day limits, which a council fits inside; a developer plan lifts them and bills per token.",
    kind: "metered",
    priceKey: "groq",
    console: "https://console.groq.com",
  },
  {
    id: "cerebras",
    service: "Cerebras",
    plan: "Free trial",
    price: null,
    cycle: "metered",
    renews: "",
    gets: "A council seat running Alibaba's open Qwen. Free trial tier with rate limits; pay-as-you-go above it.",
    kind: "metered",
    priceKey: "cerebras",
    console: "https://cloud.cerebras.ai",
  },
  {
    id: "openrouter",
    service: "OpenRouter",
    plan: "Pay as you go (free model by default)",
    price: null,
    cycle: "metered",
    renews: "",
    gets: "A council seat that can be any model. The default is one of OpenRouter's free ones, so the seat costs nothing until OPENROUTER_MODEL names a paid model.",
    kind: "metered",
    priceKey: "openrouter",
    console: "https://openrouter.ai/activity",
  },
  {
    id: "perplexity",
    service: "Perplexity",
    plan: "Pay as you go",
    price: null,
    cycle: "metered",
    renews: "",
    gets: "The council's fact-checker - the only seat that searches the live web before answering. Billed per token plus a per-request fee; about a cent a council call.",
    kind: "metered",
    priceKey: "perplexity",
    console: "https://www.perplexity.ai/settings/api",
  },
  {
    id: "vercel",
    service: "Vercel",
    plan: "Hobby",
    price: 0,
    cycle: "month",
    renews: "",
    gets: "Hosting and deploys. 100 cron jobs but never more than once a day each - which is why the calendar cannot poll on a schedule. Functions run 300s on Fluid compute.",
    kind: "free",
    console: "https://vercel.com",
  },
  {
    id: "neon",
    service: "Neon",
    plan: "Free",
    price: 0,
    cycle: "month",
    renews: "",
    gets: "The Postgres database - every memory, message and event. 0.5 GB storage, 100 compute-hours a month. Over the limit suspends compute rather than billing.",
    kind: "free",
    console: "https://console.neon.tech",
  },
  {
    id: "google-workspace",
    service: "Google Calendar + Gmail",
    plan: "Free",
    price: 0,
    cycle: "month",
    renews: "",
    gets: "OAuth into both accounts. Quota, not money - and a different Google product from the Gemini API row above, which does bill.",
    kind: "free",
    console: "https://console.cloud.google.com",
  },
  {
    id: "github",
    service: "GitHub",
    plan: "Free",
    price: 0,
    cycle: "month",
    renews: "",
    gets: "The repository and the self-edit bridge. 5,000 REST calls an hour on a personal token.",
    kind: "free",
    console: "https://github.com/your-github/atlas",
  },
];

/** Fixed commitments only. Metered rows have no monthly number to add. */
export function monthlyTotal(rows: readonly MoneyRow[]): number {
  return rows.reduce((a, r) => a + (typeof r.price === "number" ? r.price : 0), 0);
}

/**
 * the Owner can edit and save these rows, and the saved copy used to shadow the
 * defaults completely - so a service added later would never appear, and a
 * corrected figure would never reach them. Merge instead: their edits win on
 * rows they touched, and anything new shows up.
 */
export function mergeSaved(
  defaults: readonly MoneyRow[],
  saved: readonly Partial<MoneyRow>[] | null | undefined
): MoneyRow[] {
  if (!Array.isArray(saved) || !saved.length) return [...defaults];
  const byId = new Map(saved.filter((s) => s && s.id).map((s) => [s.id as string, s]));
  const out = defaults.map((d) => {
    const s = byId.get(d.id);
    byId.delete(d.id);
    return s ? ({ ...d, ...s } as MoneyRow) : d;
  });
  // Rows the Owner added themselves are kept, at the end.
  for (const leftover of byId.values()) out.push(leftover as MoneyRow);
  return out;
}

/** Days since the price table was last read off the vendors' pages. */
export function priceAgeDays(nowMs: number, checkedOn: string = CHECKED_ON): number {
  const then = Date.parse(checkedOn + "T00:00:00Z");
  if (!Number.isFinite(then)) return Number.POSITIVE_INFINITY;
  return Math.max(0, Math.floor((nowMs - then) / 86_400_000));
}

/**
 * Prices are hand-read, so the only honest guard against them rotting is to
 * say out loud how old they are. Six weeks is the threshold: long enough not
 * to nag, short enough that a doubling like Gemini's on 2027-01-01 cannot
 * arrive unannounced.
 */
export const STALE_AFTER_DAYS = 42;

export function pricesAreStale(nowMs: number, checkedOn: string = CHECKED_ON): boolean {
  return priceAgeDays(nowMs, checkedOn) > STALE_AFTER_DAYS;
}

/** The token price behind a metered row, when there is one. */
export function priceFor(row: MoneyRow): TokenPrice | undefined {
  return row.priceKey ? TOKEN_PRICES[row.priceKey] : undefined;
}
