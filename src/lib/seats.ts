/**
 * a.114 - the council roster, in one place.
 *
 * Every brain ATLAS can seat, with the facts every surface needs about it:
 * which env var holds its key, which holds its model, what it defaults to,
 * where a key comes from, and whether getting one costs money. providers.ts
 * builds the adapters from this list; Settings → Brains draws its setup guide
 * from it; the Learning page, the consult_council tool and the System page ask
 * it "is this a council seat?" instead of each keeping a copy of the list -
 * three copies is how a new seat ends up on the council and missing from the
 * page that says who sat.
 *
 * Pure: no SDK, no env read at import. Safe in a client component.
 *
 * On the defaults. Every model id and price here was read off the vendor's
 * own page on 2026-09-04. Two of the old defaults were stale on that day:
 * xAI no longer serves `grok-4` at all (grok-4.6 is the current id), and
 * OpenAI still bills `gpt-5.2` but no longer lists it as a current model -
 * `gpt-5.6-terra` is the mid-tier that replaced it at about the same price.
 */

export type SeatCost = "free tier" | "free credits" | "prepaid" | "pay as you go";

export interface SeatSpec {
  /** The provider id used everywhere: registry, transcript, prices, money tab. */
  id: string;
  /** Vendor name for Settings. */
  label: string;
  /** How the council transcript names this seat. */
  seatName: string;
  keyEnv: string;
  modelEnv: string;
  defaultModel: string;
  /**
   * OpenAI-compatible base URL (chat/completions is appended). Absent for the
   * two custom adapters, Anthropic and Gemini, which speak their own wire format.
   */
  baseUrl?: string;
  baseUrlEnv?: string;
  /** Usage and balance. */
  console: string;
  /** Where a key is created. */
  getKey: string;
  cost: SeatCost;
  /** Plain words on what a key costs to get and keep. */
  costNote: string;
  /** What this seat adds that the others do not. */
  brings: string;
  /** Whether it sits on the council. Claude chairs; it is not a seat. */
  council: boolean;
}

export const SEATS: readonly SeatSpec[] = [
  {
    id: "anthropic",
    label: "Claude (Anthropic)",
    seatName: "Claude",
    keyEnv: "ANTHROPIC_API_KEY",
    modelEnv: "ANTHROPIC_MODEL",
    defaultModel: "claude-opus-5",
    console: "https://console.anthropic.com",
    getKey: "https://console.anthropic.com/settings/keys",
    cost: "prepaid",
    costNote: "Prepaid credits. The primary brain: persona, memory, every tool, every ElevenLabs voice turn.",
    brings: "The chair. Reads the table, runs the debate, writes the answer.",
    council: false,
  },
  {
    id: "openai",
    label: "OpenAI",
    seatName: "GPT",
    keyEnv: "OPENAI_API_KEY",
    modelEnv: "OPENAI_MODEL",
    defaultModel: "gpt-5.6-terra",
    baseUrl: "https://api.openai.com/v1",
    baseUrlEnv: "OPENAI_BASE_URL",
    console: "https://platform.openai.com/usage",
    getKey: "https://platform.openai.com/api-keys",
    cost: "prepaid",
    costNote: "Prepaid credits. This one key also runs the built-in voice, dictation and text-to-speech.",
    brings: "OpenAI's read on the question - and the account three other features lean on.",
    council: true,
  },
  {
    id: "xai",
    label: "Grok (xAI)",
    seatName: "Grok",
    keyEnv: "XAI_API_KEY",
    modelEnv: "XAI_MODEL",
    defaultModel: "grok-4.6",
    baseUrl: "https://api.x.ai/v1",
    baseUrlEnv: "XAI_BASE_URL",
    console: "https://console.x.ai",
    getKey: "https://console.x.ai",
    cost: "prepaid",
    costNote: "Prepaid credits; no free tier on the API. $2 in / $6 out per million tokens.",
    brings: "A different training lineage and a taste for the contrarian read.",
    council: true,
  },
  {
    id: "gemini",
    label: "Gemini (Google)",
    seatName: "Gemini",
    keyEnv: "GEMINI_API_KEY",
    modelEnv: "GEMINI_MODEL",
    defaultModel: "gemini-flash-latest",
    console: "https://aistudio.google.com",
    getKey: "https://aistudio.google.com/apikey",
    cost: "free tier",
    costNote: "An AI Studio key starts on a free tier with a daily quota. Turning on billing lifts the cap - the s39 outage was the free quota running out.",
    brings: "Google's model family, and the fastest seat measured.",
    council: true,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    seatName: "DeepSeek",
    keyEnv: "DEEPSEEK_API_KEY",
    modelEnv: "DEEPSEEK_MODEL",
    defaultModel: "deepseek-chat",
    baseUrl: "https://api.deepseek.com/v1",
    baseUrlEnv: "DEEPSEEK_BASE_URL",
    console: "https://platform.deepseek.com",
    getKey: "https://platform.deepseek.com/api_keys",
    cost: "prepaid",
    costNote: "Top up a few dollars; the cheapest paid seat by an order of magnitude.",
    brings: "A Chinese lab's frontier model - the seat most likely to disagree with the Western labs.",
    council: true,
  },
  {
    id: "mistral",
    label: "Mistral",
    seatName: "Mistral",
    keyEnv: "MISTRAL_API_KEY",
    modelEnv: "MISTRAL_MODEL",
    defaultModel: "mistral-large-latest",
    baseUrl: "https://api.mistral.ai/v1",
    baseUrlEnv: "MISTRAL_BASE_URL",
    console: "https://console.mistral.ai",
    getKey: "https://console.mistral.ai/api-keys",
    cost: "free credits",
    costNote: "The free plan carries $10 a month of API credit (mistral.ai/pricing, read 2026-09-04). Plenty for a council.",
    brings: "The European lab, and the second-fastest seat.",
    council: true,
  },
  {
    id: "groq",
    label: "Groq",
    seatName: "Groq",
    keyEnv: "GROQ_API_KEY",
    modelEnv: "GROQ_MODEL",
    defaultModel: "llama-3.3-70b-versatile",
    baseUrl: "https://api.groq.com/openai/v1",
    baseUrlEnv: "GROQ_BASE_URL",
    console: "https://console.groq.com",
    getKey: "https://console.groq.com/keys",
    cost: "free tier",
    costNote: "A free plan with per-minute and per-day limits - enough for a council. A developer plan lifts them.",
    brings: "Meta's open Llama, served faster than anyone else serves anything.",
    council: true,
  },
  {
    id: "cerebras",
    label: "Cerebras",
    seatName: "Cerebras",
    keyEnv: "CEREBRAS_API_KEY",
    modelEnv: "CEREBRAS_MODEL",
    defaultModel: "qwen-3.8-27b",
    baseUrl: "https://api.cerebras.ai/v1",
    baseUrlEnv: "CEREBRAS_BASE_URL",
    console: "https://cloud.cerebras.ai",
    getKey: "https://cloud.cerebras.ai",
    cost: "free tier",
    costNote: "A free trial tier with rate limits; pay-as-you-go above it.",
    brings: "Alibaba's open Qwen, on wafer-scale chips - a second open-weights voice on the table.",
    council: true,
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    seatName: "OpenRouter",
    keyEnv: "OPENROUTER_API_KEY",
    modelEnv: "OPENROUTER_MODEL",
    defaultModel: "nvidia/nemotron-3.5-lightning:free",
    baseUrl: "https://openrouter.ai/api/v1",
    baseUrlEnv: "OPENROUTER_BASE_URL",
    console: "https://openrouter.ai/activity",
    getKey: "https://openrouter.ai/keys",
    cost: "free tier",
    costNote: "The default model is one of OpenRouter's free ones (rate-limited, $0). The same key reaches hundreds of paid models - change OPENROUTER_MODEL and the seat becomes that model.",
    brings: "One key, every model. The seat that can be anyone - by default, NVIDIA's Nemotron, a lineage no other seat has.",
    council: true,
  },
  {
    id: "perplexity",
    label: "Perplexity",
    seatName: "Perplexity",
    keyEnv: "PERPLEXITY_API_KEY",
    modelEnv: "PERPLEXITY_MODEL",
    defaultModel: "sonar",
    // No /v1: Perplexity's endpoint is https://api.perplexity.ai/chat/completions.
    baseUrl: "https://api.perplexity.ai",
    baseUrlEnv: "PERPLEXITY_BASE_URL",
    console: "https://www.perplexity.ai/settings/api",
    getKey: "https://www.perplexity.ai/settings/api",
    cost: "prepaid",
    costNote: "Prepaid credits. $1 in / $1 out per million tokens plus $5-12 per 1,000 requests - about a cent a council call, mostly the request fee.",
    brings: "The only seat that searches the live web before it answers. The council's fact-checker.",
    council: true,
  },
];

/** Provider ids that sit on the council (everyone but the chair). */
export const COUNCIL_SEAT_IDS: readonly string[] = SEATS.filter((s) => s.council).map((s) => s.id);

export function isCouncilSeat(id: string): boolean {
  return COUNCIL_SEAT_IDS.includes(id);
}

export function seatSpec(id: string): SeatSpec | undefined {
  return SEATS.find((s) => s.id === id);
}

/**
 * COUNCIL_SEATS narrows who sits: a comma-separated list of provider ids.
 * Unset or empty means every brain with a key. Case and spaces are forgiven;
 * an id that names no seat is simply ignored. Claude is never on the list
 * because Claude chairs.
 */
export function rosterAllows(id: string, roster: string | undefined): boolean {
  const list = (roster ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return list.length === 0 || list.includes(id.trim().toLowerCase());
}
