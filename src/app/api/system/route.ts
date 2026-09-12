import { NextResponse } from "next/server";
import { db } from "@/db";
import { sql } from "drizzle-orm";
import { providerStatus } from "@/lib/providers";
import { SEATS } from "@/lib/seats";
import { listFiles } from "@/lib/github";
import { APP_VERSION, VOICE_BUILD } from "@/lib/version";
import { NODES, LINKS, ENV_KEYS } from "@/lib/systemmap";
import {
  elMinutes,
  elMinutesRange,
  elMinutesPublished,
} from "@/lib/voicecost";
import { TOKEN_PRICES, VOICE_PRICES, PLATFORMS, CHECKED_ON } from "@/lib/pricing";

export const maxDuration = 60;

/**
 * GET /api/system - the live half of the system map (v0.9 alpha.22, s26).
 *
 * src/lib/systemmap.ts says what ATLAS is made of and why. This says what
 * state each of those things is in right now: which brains answer, what the
 * voice agent is actually configured as, how many rows are in each table,
 * which environment variables exist (names only - never values), and what
 * is deployed.
 *
 * Everything here is best-effort and independently guarded: one dead
 * external service must degrade its own node, not blank the whole map.
 */

async function guard<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

export async function GET() {
  const live: Record<string, unknown> = {};

  const [tables, el, elSub, repo, providers] = await Promise.all([
    // ── tables and row counts ──
    guard(async () => {
      const rows = (await db.execute(sql`
        SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
      `)) as unknown as Array<{ table_name: string }>;
      const names = Array.from(rows).map((r) => r.table_name).sort();
      const counts: Record<string, number> = {};
      for (const t of names) {
        try {
          const r = (await db.execute(
            sql.raw('SELECT count(*)::int AS n FROM "' + t + '"')
          )) as unknown as Array<{ n: number }>;
          counts[t] = Array.from(r)[0]?.n ?? 0;
        } catch {
          counts[t] = -1;
        }
      }
      return { names, counts };
    }, { names: [] as string[], counts: {} as Record<string, number> }),

    // ── the ElevenLabs agent, as configured right now ──
    guard(async () => {
      const key = process.env.ELEVENLABS_API_KEY;
      const id = process.env.ELEVENLABS_AGENT_ID;
      if (!key || !id) return null;
      const r = await fetch("https://api.elevenlabs.io/v1/convai/agents/" + id, {
        headers: { "xi-api-key": key },
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) return null;
      const a = (await r.json()) as {
        name?: string;
        conversation_config?: {
          tts?: Record<string, unknown>;
          asr?: Record<string, unknown>;
          turn?: Record<string, unknown>;
          conversation?: Record<string, unknown>;
          agent?: { first_message?: string; language?: string };
        };
      };
      const cc = a.conversation_config ?? {};
      return {
        name: a.name ?? null,
        model: cc.tts?.model_id ?? null,
        voiceId: cc.tts?.voice_id ?? null,
        outputFormat: cc.tts?.agent_output_audio_format ?? null,
        inputFormat: cc.asr?.user_input_audio_format ?? null,
        asrProvider: cc.asr?.provider ?? null,
        asrQuality: cc.asr?.quality ?? null,
        expressive: cc.tts?.expressive_mode ?? null,
        phonemeTags: cc.tts?.enable_phoneme_tags ?? null,
        stability: cc.tts?.stability ?? null,
        similarity: cc.tts?.similarity_boost ?? null,
        speed: cc.tts?.speed ?? null,
        normalisation: cc.tts?.text_normalisation_type ?? null,
        speculativeTurn: cc.turn?.speculative_turn ?? null,
        turnTimeout: cc.turn?.turn_timeout ?? null,
        turnModel: cc.turn?.turn_model ?? null,
        eagerness: cc.turn?.turn_eagerness ?? null,
        softTimeout: cc.turn?.soft_timeout_config ?? null,
        keywords: cc.asr?.keywords ?? null,
        clientEvents: cc.conversation?.client_events ?? null,
        maxDuration: cc.conversation?.max_duration_seconds ?? null,
        textOnly: cc.conversation?.text_only ?? null,
        firstMessage: cc.agent?.first_message ?? null,
      };
    }, null as Record<string, unknown> | null),

    // ── the ElevenLabs account ──
    guard(async () => {
      const key = process.env.ELEVENLABS_API_KEY;
      if (!key) return null;
      const r = await fetch("https://api.elevenlabs.io/v1/user/subscription", {
        headers: { "xi-api-key": key },
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) return null;
      const s = (await r.json()) as Record<string, unknown>;
      const used = Number(s.character_count ?? 0);
      const limit = Number(s.character_limit ?? 0);
      const reset = Number(s.next_character_count_reset_unix ?? 0);
      return {
        tier: s.tier ?? null,
        status: s.status ?? null,
        used,
        limit,
        remaining: Math.max(0, limit - used),
        minutesLeft: elMinutes(Math.max(0, limit - used)),
        minutesTotal: elMinutes(limit),
        // a.41: the honest spread, and what ElevenLabs themselves would claim.
        // A single mid-range number reads as precision it has not earned.
        minutesLeftRange: elMinutesRange(Math.max(0, limit - used)),
        minutesLeftPublished: elMinutesPublished(Math.max(0, limit - used)),
        // The one field that decides whether she spills into a bill or stops
        // mid-sentence. pricing.ts asserted this in prose, with a date on it,
        // and was wrong within a day of the Owner flipping the switch - while the
        // truth sat in a response this route was already fetching.
        autoTopUp:
          typeof s.can_extend_character_limit === "boolean"
            ? s.can_extend_character_limit
            : null,
        resetsAt: reset ? new Date(reset * 1000).toISOString() : null,
      };
    }, null as Record<string, unknown> | null),

    // ── the repository ──
    guard(async () => {
      const tree = (await listFiles("main")) as {
        files?: { path: string; size?: number }[];
      };
      const files = tree.files ?? [];
      const src = files.filter((f) => f.path.startsWith("src/"));
      return {
        files: files.length,
        sourceFiles: src.length,
        sourceKB: Math.round(src.reduce((a, f) => a + (f.size ?? 0), 0) / 1024),
        routes: files.filter((f) => /^src\/app\/api\/.*route\.ts$/.test(f.path)).length,
        pages: files.filter((f) => /^src\/app\/.*page\.tsx$/.test(f.path)).length,
      };
    }, null as Record<string, unknown> | null),

    guard(async () => providerStatus(), [] as { id: string; available: boolean }[]),
  ]);

  for (const p of providers) live["provider." + p.id] = p.available ? "online" : "no key";
  for (const [t, n] of Object.entries(tables.counts)) live["table." + t] = n + " rows";

  live.version = "v" + APP_VERSION + " - " + VOICE_BUILD;
  live.db = tables.names.length + " tables";
  live.memories = (tables.counts.memories ?? 0) + " memories";
  live.el = el
    ? String(el.model ?? "?") + " - " + String(el.outputFormat ?? "?")
    : "not configured";
  live.elVoice = el ? "voice " + String(el.voiceId ?? "?").slice(0, 8) : "unknown";
  live.elAsr = el ? String(el.asrProvider ?? "?") + " " + String(el.inputFormat ?? "?") : "unknown";
  live.rt = providers.find((p) => p.id === "openai")?.available ? "ready" : "no OpenAI key";
  live.repo = repo
    ? String(repo.files) + " files, " + String(repo.sourceKB) + " kB of source"
    : "unreachable";
  live.push = process.env.VAPID_PUBLIC_KEY ? "keys present" : "no VAPID keys";
  live.helper = process.env.HELPER_SECRET ? "secret set, daemon not confirmed" : "not configured";
  live.shipGate = "enforced";

  // ── balances ──
  // a.26: the Owner asked what the balance is with each platform. Only ElevenLabs
  // will tell an API key. Anthropic, OpenAI, xAI, Google, DeepSeek and
  // Mistral all keep spend behind a console login, so those say so and link
  // out rather than showing a number nobody measured.
  const CONSOLE_ONLY = "spend is console-only - no balance API";
  const sub = elSub as Record<string, unknown> | null;
  live["bal.elevenlabs"] = sub
    ? String(sub.tier ?? "?") +
      " - " +
      Number(sub.remaining ?? 0).toLocaleString("en-US") +
      " of " +
      Number(sub.limit ?? 0).toLocaleString("en-US") +
      " credits left (about " +
      (Array.isArray(sub.minutesLeftRange)
        ? sub.minutesLeftRange[0] + "-" + sub.minutesLeftRange[1]
        : String(sub.minutesLeft ?? "?")) +
      " min measured, " +
      String(sub.minutesLeftPublished ?? "?") +
      " at ElevenLabs published rate), " +
      (sub.autoTopUp === true
        ? "Auto Top Up ON - past zero she bills at $0.18/min rather than going quiet"
        : sub.autoTopUp === false
          ? "Auto Top Up OFF - at zero she goes SILENT mid-sentence"
          : "top-up posture unreadable") +
      ", resets " +
      (sub.resetsAt ? String(sub.resetsAt).slice(0, 10) : "unknown")
    : "no ElevenLabs key";
  for (const p of SEATS.map((s) => s.id)) {
    const keyed = providers.find((x) => x.id === p)?.available;
    live["bal." + p] = keyed ? CONSOLE_ONLY : "no key set";
  }
  const totalRows = Object.values(tables.counts).reduce((a, n) => a + Math.max(0, n), 0);
  live["bal.neon"] =
    "free plan - " +
    totalRows.toLocaleString("en-US") +
    " rows across " +
    tables.names.length +
    " tables, of 0.5 GB";
  live["bal.vercel"] = "Hobby - $0, cron once a day, 100 GB transfer a month";
  live["bal.github"] = repo ? String(repo.files) + " files tracked" : "unreachable";
  live["bal.google"] = "free - quota, not money";

  const voiceSessions = await guard(async () => {
    const rows = (await db.execute(sql`
      SELECT engine, count(*)::int AS sessions, coalesce(sum(turns),0)::int AS turns
      FROM voice_sessions WHERE ended_at > now() - interval '30 days' GROUP BY engine
    `)) as unknown as Array<{ engine: string; sessions: number; turns: number }>;
    return Array.from(rows);
  }, [] as { engine: string; sessions: number; turns: number }[]);
  live.voiceSessions = voiceSessions.length
    ? voiceSessions.map((v) => v.engine + ": " + v.turns + " turns").join(", ")
    : "no sessions yet";

  const google = await guard(async () => {
    const rows = (await db.execute(sql`
      SELECT email, status FROM google_accounts
    `)) as unknown as Array<{ email: string; status: string }>;
    return Array.from(rows);
  }, [] as { email: string; status: string }[]);
  live.google = google.length
    ? google.map((g) => g.email.split("@")[0] + ": " + g.status).join(", ")
    : "none connected";

  const env = ENV_KEYS.map((e) => ({
    ...e,
    present: Boolean(process.env[e.key]),
  }));

  return NextResponse.json({
    nodes: NODES,
    links: LINKS,
    live,
    env,
    detail: { el, elSub, repo, tables: tables.names, counts: tables.counts, voiceSessions },
    pricing: { tokens: TOKEN_PRICES, voice: VOICE_PRICES, platforms: PLATFORMS, checkedOn: CHECKED_ON },
    generatedAt: new Date().toISOString(),
  });
}
