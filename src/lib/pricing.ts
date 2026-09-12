/**
 * What ATLAS costs to run, per unit (v0.9 alpha.26, s27, the Owner's ask).
 *
 * the Owner asked the system map to say "how much each token is" and what the
 * balance is with each platform. Two different questions, and only one of
 * them has a live answer:
 *
 *  - UNIT PRICE is a published number. It is stated here, with the page it
 *    came from and the day it was read, because no vendor exposes a pricing
 *    API. A stated number that says when it was checked is honest; a stated
 *    number pretending to be live is not.
 *  - BALANCE is live where the vendor will tell an API key (ElevenLabs) and
 *    genuinely unavailable where they will not (Anthropic, OpenAI, xAI,
 *    Google, DeepSeek and Mistral all keep spend behind a console login).
 *    Those say so and link to the console rather than inventing a figure.
 *
 * Everything below was read from the vendors' own pages on CHECKED_ON.
 * When a price moves, change it here - it is the only place it is written.
 */

/**
 * The day this table was last read off the vendors' own pages.
 *
 * a.68 re-read Anthropic and Gemini (both unchanged: $5/$25 with a $6.25
 * cache write, and $0.75/$3.75 promotional through 2026-12-31). The other
 * seats were NOT re-read that day and still carry their 2026-08-18 reading -
 * so this stamp is the OLDEST of them, not the newest. A date that means
 * "some of this was checked recently" would be worse than no date.
 */
export const CHECKED_ON = "2026-08-18";

/** Entries re-read more recently than CHECKED_ON, with the day. */
export const RECHECKED: Record<string, string> = {
  anthropic: "2026-08-21",
  // a.114 re-read these off the vendors' pages while seating the new brains.
  gemini: "2026-09-04",
  openai: "2026-09-04",
  xai: "2026-09-04",
  mistral: "2026-09-04",
  groq: "2026-09-04",
  cerebras: "2026-09-04",
  openrouter: "2026-09-04",
  perplexity: "2026-09-04",
};

export interface TokenPrice {
  /** The model ATLAS actually calls, not the vendor's headline model. */
  model: string;
  /** USD per 1M input tokens. null when the vendor does not publish it. */
  input: number | null;
  /** USD per 1M output tokens. */
  output: number | null;
  /** USD per 1M cached input tokens, where offered. */
  cached?: number | null;
  /** Where the number came from. */
  source: string;
  /** Anything that changes what the number means. */
  note?: string;
  /** Whether the figure is for THIS model or its published family. */
  exact: boolean;
}

/**
 * Per-brain token prices. Keyed by the provider id used in providers.ts so
 * the map, Settings and the deep check all read the same table.
 */
export const TOKEN_PRICES: Record<string, TokenPrice> = {
  anthropic: {
    model: "claude-opus-5",
    input: 5,
    output: 25,
    cached: 0.5,
    source: "claude.com/pricing",
    note: "Cache write is $6.25/1M. Opus is the expensive seat on purpose - it is the one that has to be right.",
    exact: true,
  },
  openai: {
    model: "gpt-5.6-terra",
    input: 2,
    output: 12,
    source: "developers.openai.com/api/docs/pricing",
    note: "a.114 moved the seat here from gpt-5.2, which OpenAI still billed ($1.75/$14) but no longer listed as a current model. terra is the mid tier: sol is $4/$20, luna $0.20/$1.20, gpt-6-astra $10/$50.",
    exact: true,
  },
  xai: {
    model: "grok-4.6",
    input: 2,
    output: 6,
    cached: 0.5,
    source: "docs.x.ai/docs/models",
    note: "a.114: the seat ran on grok-4, which xAI no longer serves at all - every council round it sat in was a silent seat error. Rates double above 200k context.",
    exact: true,
  },
  gemini: {
    model: "gemini-flash-latest",
    input: 0.75,
    output: 3.75,
    cached: 0.075,
    source: "ai.google.dev/gemini-api/docs/pricing",
    note: "Promotional through 2026-12-31, then doubles to $1.50/$7.50 on 2027-01-01. The alias tracks whichever Flash is newest, so the model can change under ATLAS without a deploy.",
    exact: false,
  },
  deepseek: {
    model: "deepseek-chat",
    input: 0.66,
    output: 1.98,
    cached: 0.022,
    source: "api-docs.deepseek.com/quick_start/pricing",
    note: "Off-peak rate for the V4-Pro tier. Peak (01:00-04:00 and 06:00-10:00 UTC) is double. Cache hits are ~3% of a miss, which is the cheapest cached input of any seat here.",
    exact: false,
  },
  mistral: {
    model: "mistral-large-latest",
    input: 0.5,
    output: 1.5,
    cached: 0.05,
    source: "docs.mistral.ai/inference/pricing",
    note: "Mistral Large 3. Cheaper than their Medium tier - that is what the page says, not a transcription error.",
    exact: true,
  },
  // a.114 - the four new seats, read 2026-09-04.
  groq: {
    model: "llama-3.3-70b-versatile",
    input: null,
    output: null,
    source: "console.groq.com/docs/models",
    note: "Groq lists Llama pricing as 'contact sales'; on the free plan it costs nothing within the rate limits. The one published Groq rate is openai/gpt-oss-120b at $0.15/$0.60.",
    exact: false,
  },
  cerebras: {
    model: "qwen-3.8-27b",
    input: null,
    output: null,
    source: "inference-docs.cerebras.ai/models/overview",
    note: "Free trial tier with rate limits. Paid rates live in the console, not on the docs page that was read.",
    exact: false,
  },
  openrouter: {
    model: "nvidia/nemotron-3.5-lightning:free",
    input: 0,
    output: 0,
    source: "openrouter.ai/api/v1/models",
    note: "A ':free' model is $0 with rate limits. Change OPENROUTER_MODEL and the price is whatever that model lists - the same key reaches gemini-3.8-flash at $0.75/$3.75, grok-4.6 at $2/$6, deepseek-v4-flash at $0.065/$0.18.",
    exact: true,
  },
  perplexity: {
    model: "sonar",
    input: 1,
    output: 1,
    source: "docs.perplexity.ai/getting-started/pricing",
    note: "Plus $5-12 per 1,000 requests depending on search context. The request fee, not the tokens, is most of a council call - about a cent. sonar-pro is $3/$15 plus $6-14 per 1,000.",
    exact: true,
  },
  stub: {
    model: "stub",
    input: 0,
    output: 0,
    source: "in-process",
    note: "Canned replies. Exists so a missing key degrades to something polite instead of a stack trace.",
    exact: true,
  },
};

/** Voice is not priced in text tokens, so it gets its own table. */
export const VOICE_PRICES = {
  realtime: {
    model: "gpt-realtime-2.1",
    textInput: 4,
    textOutput: 24,
    audioInput: 32,
    audioOutput: 64,
    source: "developers.openai.com/api/docs/pricing",
    note: "Audio tokens are the whole cost of the built-in engine - text is a rounding error next to $64/1M out. gpt-realtime-2.1-mini is $10 in / $20 out for audio, roughly a third, and is a one-env-var change (REALTIME_MODEL).",
  },
  transcribe: {
    model: "whisper-1",
    perMinute: 0.006,
    source: "developers.openai.com/api/docs/pricing",
    note: "gpt-4o-mini-transcribe is half this at $0.003/min. a.30 made this a STANDING cost on the rt track, not just dictation: input transcription is switched on in the session mint, because without it OpenAI emits no user transcript at all and half of every rt conversation would be unrecordable. About $0.36 an hour of talking. Override with RT_TRANSCRIBE_MODEL.",
  },
  tts: {
    model: "tts-1",
    perMillionChars: 15,
    source: "developers.openai.com/api/docs/pricing",
    note: "tts-1-hd is $30/1M characters.",
  },
  agent: {
    plan: "ElevenLabs Creator",
    monthly: 22,
    perMinuteOverage: 0.18,
    source: "elevenlabs.io/app/subscription plan-comparison table, re-read 2026-08-19",
    note:
      "WHETHER there is an overage is not a constant and is no longer asserted here. It turns on can_extend_character_limit, which /api/system reads live from the ElevenLabs API on every request and reports as bal.elevenlabs. a.33 wrote 'Auto Top Up is OFF, she goes SILENT at zero' into this file with a date on it; the setting changed the next evening and the sentence was false within a day - which is the whole argument for reading it instead of stating it. What IS stable: $0.18 per extra minute on Creator, re-confirmed on the plan-comparison table 2026-08-19. Two ElevenLabs surfaces disagree on that price - the plan table says $0.18, while the ElevenAgents help-centre page cited here through s29 said $0.08 with a 95% discount for silence over 10s - and $0.18 is the figure attached to THIS plan, so it is the one carried. Credits per minute is measured, not published: see src/lib/voicecost.ts.",
  },
} as const;

/** Flat platform costs and the ceilings that come with them. */
export const PLATFORMS = [
  {
    id: "elevenlabs",
    name: "ElevenLabs Creator",
    price: "$22 / month",
    balance: "live",
    limits: [
      "Credit balance, renewal date and top-up posture are read live from the ElevenLabs API - see bal.elevenlabs on the System page. The allowance is the plan grant plus any pay-as-you-go credit, so it is not a fixed number: it read from the account when this was written",
      "About 440-670 credits per minute measured from her own calls, against ElevenLabs own published rate of 1,000 - both are reported, because budgeting against the flattering one changes what they do",
      "$0.18 per extra minute when top-up is on; when it is off she goes SILENT at zero rather than spilling into a bill",
      "10 concurrent calls",
      "silence longer than 10s is billed at 5%",
    ],
    console: "https://elevenlabs.io/app/usage",
  },
  {
    id: "neon",
    name: "Neon Postgres, Free plan",
    price: "$0",
    balance: "not exposed to an API key",
    limits: [
      "0.5 GB of storage",
      "100 compute-hours a month",
      "5 GB of egress a month",
      "scale-to-zero after 5 minutes idle is mandatory - the first query after a quiet spell pays the wake-up",
      "over the limit suspends compute rather than billing",
    ],
    console: "https://console.neon.tech",
  },
  {
    id: "vercel",
    name: "Vercel Hobby",
    price: "$0",
    balance: "not exposed to an API key",
    limits: [
      "cron jobs run at most once a day - 100 of them, but never more often than daily",
      "functions may run 300s with Fluid compute; 60s on projects created before 2025-04-23",
      "100 GB of fast data transfer a month",
      "100 deployments a day",
    ],
    console: "https://vercel.com",
  },
  {
    id: "google",
    name: "Google Calendar + Gmail API",
    price: "$0",
    balance: "quota, not money",
    limits: ["1,000,000 Calendar queries a day", "Gmail quota is per-user and generous at this volume"],
    console: "https://console.cloud.google.com",
  },
  {
    id: "github",
    name: "GitHub",
    price: "$0",
    balance: "not metered",
    limits: ["5,000 REST calls an hour on a personal token"],
    console: "https://github.com/YOUR-GITHUB-USER/atlas",
  },
] as const;

/** "$5.00 / $25.00 per 1M" - or an honest blank. */
export function priceLine(p: TokenPrice | undefined): string {
  if (!p) return "not recorded";
  if (p.input == null || p.output == null) return "not published for this model version";
  const f = (n: number) => "$" + (n < 1 ? n.toFixed(3) : n.toFixed(2));
  return f(p.input) + " in / " + f(p.output) + " out per 1M tokens";
}

/** What one average turn costs, for people who do not think in millions. */
export function perTurn(p: TokenPrice | undefined, inTok = 6000, outTok = 120): string {
  if (!p || p.input == null || p.output == null) return "unknown";
  const usd = (inTok / 1e6) * p.input + (outTok / 1e6) * p.output;
  return usd < 0.01 ? "under a cent a turn" : "about $" + usd.toFixed(3) + " a turn";
}
