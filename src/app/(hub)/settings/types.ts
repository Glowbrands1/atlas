/**
 * Shapes the settings rooms share.
 *
 * These were declared three times in the old 1,644-line page — once per tab
 * that happened to need them — and the copies had already drifted: the
 * Overview's Quota carried `remaining` while the Money tab's carried the
 * same field under the same name but with a different optionality. Declared
 * once, imported where needed.
 *
 * Everything here mirrors what an API route already returns. Nothing in this
 * file talks to a database, so it is safe to import from a client component.
 */

/** /api/agents/token — the ElevenLabs credit balance, as the route reports it. */
export interface Quota {
  /** False when the server has no ElevenLabs key at all — NOT the same as zero credits. */
  configured: boolean;
  /** True when a call would actually succeed right now. */
  ok: boolean;
  tier?: string | null;
  used?: number;
  limit?: number;
  remaining?: number;
  resetsAt?: string | null;
  error?: string;
}

/** /api/voicelog?compare=1 — measured behaviour per engine, last 30 days. */
export interface EngineStat {
  engine: string;
  sessions: number;
  turns: number;
  /** Time to first audio, in ms. Null when nothing has been measured yet. */
  ttfa: number | null;
  /** Percentage of turns answered in ten words or fewer. */
  brevity: number | null;
  unprompted: number;
  brain_calls: number;
  last_used: string | null;
}

/** /api/google/accounts — one connected Google account. */
export interface GoogleAccount {
  id: number;
  email: string;
  label: string;
  status: string;
  lastSyncedAt: string | null;
  lastEventCount: number;
}

/**
 * /api/system detail.el — the live ElevenLabs agent configuration.
 *
 * Everything is `unknown` on purpose. This is a third party's response
 * shape, it changes without notice, and the page's job is to REPORT what
 * came back rather than to assert it matched a type. Each call site narrows
 * what it uses and falls back to "-" for what it cannot read, which is why a
 * field they rename shows as unknown instead of crashing the room.
 */
export interface ElConfig {
  model?: unknown;
  voiceId?: unknown;
  outputFormat?: unknown;
  inputFormat?: unknown;
  asrProvider?: unknown;
  asrQuality?: unknown;
  expressive?: unknown;
  phonemeTags?: unknown;
  stability?: unknown;
  similarity?: unknown;
  speed?: unknown;
  normalisation?: unknown;
  speculativeTurn?: unknown;
  turnTimeout?: unknown;
  turnModel?: unknown;
  clientEvents?: string[] | null;
  maxDuration?: unknown;
  textOnly?: unknown;
  firstMessage?: unknown;
  eagerness?: unknown;
  softTimeout?: { timeout_seconds?: number; message?: string } | null;
  keywords?: string[] | null;
}

/** One environment variable, reported by name only — no value is ever read. */
export interface EnvEntry {
  key: string;
  what: string;
  critical: boolean;
  present: boolean;
}

/** /api/voicelog — one durable voice-pipeline event. */
export interface VoiceEvent {
  stage: string;
  detail: string | null;
  at: string;
}
