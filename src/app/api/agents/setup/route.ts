import { NextResponse } from "next/server";

export const maxDuration = 60;

/**
 * POST /api/agents/setup - configurator AND diagnostics for the ElevenLabs
 * agent (v0.9 alpha.22, s26). The dashboard hides voice/audio/auth settings
 * behind a redesigned UI; the API does not. Cookie-gated like every session
 * route; the ElevenLabs key stays server-side.
 *
 * ops:
 *   { op: "inspect" }               -> voice list + agent config, redacted
 *   { op: "subscription" }          -> plan, credits used/left, reset date
 *   { op: "conversations", limit? } -> recent calls for this agent
 *   { op: "conversation", id }      -> one call: transcript, timings, end reason
 *   { op: "voice", voiceId? }       -> the voice behind the voice: labels, settings
 *   { op: "apply", ...tunables }    -> PATCH the agent
 *
 * Ground truth for every field name here is api.elevenlabs.io/openapi.json -
 * not the docs site and not the dashboard (s25 lesson). That is what caught
 * eleven_turbo_v2_5 being a deprecated alias and optimize_streaming_latency
 * being a documented no-op.
 */

const API = "https://api.elevenlabs.io";

// Straight out of the OpenAPI schema - TTSConversationalModel and
// TTSOutputFormat. eleven_turbo_v2* are deprecated aliases of flash and are
// deliberately not offered. pcm_44100/48000 exist in the enum but 44.1 kHz
// output is a Pro-tier feature, so they are not offered either.
const MODELS = [
  "eleven_v3_conversational",
  "eleven_multilingual_v2",
  "eleven_flash_v2_5",
  "eleven_flash_v2",
];
const FORMATS = ["pcm_24000", "pcm_22050", "pcm_16000"];
const EAGERNESS = ["patient", "normal", "eager"];

/**
 * a.23 - keyword boosting for the transcriber.
 *
 * Scribe scores candidate words; these are the ones that are load-bearing in
 * the Owner's life and rare in general English, so a small nudge stops them being
 * heard as something plausible-but-wrong. Evidence from the 8/18 call:
 * "calendar" arrived as "toilet". No secrets here - just their vocabulary.
 */
const KEYWORDS = [
  "Atlas",
  "Owner",
  "calendar",
  "schedule",
  "tomorrow",
  "Acme",
  "Orion",
  "brief",
  "outbox",
  "inbox",
  "memory",
  "project",
  "council",
  "pulse",
];

/**
 * a.23 - never leave dead air.
 *
 * On 8/18 the Owner waited 8.7 seconds after speaking before hearing anything, and
 * 5.4 of the next 5.9 were the brain thinking. They said "Hello?" into the gap,
 * which is exactly what a person does when a line has gone dead. ElevenLabs
 * will speak a filler while it waits for the model; it was switched off.
 */
const FILLERS = [
  "One second.",
  "Let me look.",
  "Checking now.",
  "Right, hold on.",
];

/**
 * a.22 - the agent was running the ElevenLabs DEFAULT client_events set,
 * which omits both "conversation_initiation_metadata" and "ping".
 *
 * Without ping there is no keepalive on a socket that goes quiet while the Owner
 * thinks, and nothing measures the link. Without the handshake event the
 * client can never confirm that the sample rate it is about to decode at is
 * the rate the agent is actually speaking at - the one contract that, when
 * broken, makes her play back slow and low. Both are cheap. Both are on now.
 *
 * a.27 - vad_score and tentative_user_transcript are on too, and they are
 * the reason the dead-line watchdog stopped killing healthy calls.
 *
 * Nothing in the a.22 set arrives while the Owner is speaking. Between her last
 * word and their committed transcript the wire carried ping and nothing else,
 * so the client could not tell a man mid-sentence from a line that had gone
 * deaf, and twice it guessed wrong and hung up on them. vad_score streams
 * several times a second for as long as the ASR pipeline is alive; that is
 * a heartbeat rather than an inference. Both names are verified against the
 * ClientEvent enum in api.elevenlabs.io/openapi.json - the whole reason s27
 * left this undone was that it could not check the enum from a cloud
 * session, and a wrong value fails the entire PATCH.
 *
 * Neither is charged: ElevenLabs bills voice credits on synthesis, and
 * these are metadata frames.
 */
const CLIENT_EVENTS = [
  "conversation_initiation_metadata",
  "audio",
  "interruption",
  "user_transcript",
  "tentative_user_transcript",
  "agent_response",
  "agent_response_correction",
  "vad_score",
  "ping",
];

function redact(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(redact);
  if (x && typeof x === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
      // Narrow on purpose: the old /key/ swallowed "keywords", which is a
      // tuning field the Owner needs to see, not a credential.
      if (/api[-_]?key|(^|_)key$|secret|token|password|passcode/i.test(k))
        out[k] = "[redacted]";
      else out[k] = redact(v);
    }
    return out;
  }
  return x;
}

/** Clamp a client-supplied number into a range, or undefined if not a number. */
function num(v: unknown, lo: number, hi: number): number | undefined {
  if (typeof v !== "number" || !isFinite(v)) return undefined;
  return Math.min(hi, Math.max(lo, v));
}

function bool(v: unknown): boolean | undefined {
  return typeof v === "boolean" ? v : undefined;
}

interface Body {
  op?: string;
  voiceId?: string;
  model?: string;
  format?: string;
  stability?: unknown;
  speed?: unknown;
  similarity?: unknown;
  expressive?: unknown;
  phonemeTags?: unknown;
  turnTimeout?: unknown;
  speculativeTurn?: unknown;
  eagerness?: string;
  fillers?: unknown;
  firstMessage?: unknown;
  id?: unknown;
  limit?: unknown;
}

export async function POST(req: Request) {
  const key = process.env.ELEVENLABS_API_KEY;
  const agentId = process.env.ELEVENLABS_AGENT_ID;
  if (!key || !agentId)
    return NextResponse.json({ error: "not configured" }, { status: 503 });
  const body = (await req.json().catch(() => null)) as Body | null;
  const H = { "xi-api-key": key, "Content-Type": "application/json" };
  const get = async (path: string) => {
    const r = await fetch(API + path, { headers: H, cache: "no-store" });
    if (!r.ok) return { error: r.status, detail: (await r.text()).slice(0, 300) };
    return r.json();
  };

  try {
    if (body?.op === "inspect") {
      const vs = (await get("/v1/voices")) as {
        voices?: { voice_id?: string; name?: string; category?: string }[];
      };
      const voices = (vs.voices ?? []).map((v) => ({
        id: v.voice_id,
        name: v.name,
        category: v.category,
      }));
      const agent = await get("/v1/convai/agents/" + agentId);
      return NextResponse.json({ voices, agent: redact(agent) });
    }

    /**
     * a.22 - the account view. Creator is metered in MINUTES, not dollars
     * (the credit balance divided by 1,000 is roughly the agent-minutes), and the ceiling that
     * actually bites is the minute one. Settings shows both.
     */
    if (body?.op === "subscription") {
      const s = (await get("/v1/user/subscription")) as Record<string, unknown>;
      const used = Number(s.character_count ?? 0);
      const limit = Number(s.character_limit ?? 0);
      const reset = Number(s.next_character_count_reset_unix ?? 0);
      return NextResponse.json({
        tier: s.tier ?? null,
        status: s.status ?? null,
        used,
        limit,
        remaining: Math.max(0, limit - used),
        // 1000 credits is roughly one agent-minute on the conversational
        // stack; this is the number that runs out, so it is the number shown.
        minutesLeft: Math.round(Math.max(0, limit - used) / 1000),
        minutesTotal: Math.round(limit / 1000),
        resetsAt: reset ? new Date(reset * 1000).toISOString() : null,
        voiceSlots: s.voice_limit ?? null,
        voiceSlotsUsed: s.voice_slots_used ?? null,
        raw: redact(s),
      });
    }

    /**
     * a.22 - THE diagnostic that was missing. When the Owner says "she went quiet",
     * the ElevenLabs conversation record is ground truth: it knows what she
     * heard, what she said, how long each turn took, and why the call ended.
     * The client-side ring buffer never could - it is per serverless instance
     * and it lies by omission.
     */
    if (body?.op === "conversations") {
      const limit = num(body.limit, 1, 30) ?? 10;
      const list = (await get(
        "/v1/convai/conversations?agent_id=" +
          encodeURIComponent(agentId) +
          "&page_size=" +
          limit
      )) as { conversations?: Record<string, unknown>[]; error?: number };
      return NextResponse.json({ conversations: list.conversations ?? [], error: list.error ?? null });
    }

    if (body?.op === "conversation") {
      const id = typeof body.id === "string" ? body.id : "";
      if (!/^[A-Za-z0-9_-]{4,80}$/.test(id))
        return NextResponse.json({ error: "bad id" }, { status: 400 });
      const c = (await get("/v1/convai/conversations/" + id)) as Record<string, unknown>;
      return NextResponse.json({ conversation: redact(c) });
    }

    if (body?.op === "voice") {
      const vid = typeof body.voiceId === "string" ? body.voiceId : "";
      if (vid && !/^[A-Za-z0-9]+$/.test(vid))
        return NextResponse.json({ error: "bad voiceId" }, { status: 400 });
      let id = vid;
      if (!id) {
        const a = (await get("/v1/convai/agents/" + agentId)) as {
          conversation_config?: { tts?: { voice_id?: string } };
        };
        id = String(a.conversation_config?.tts?.voice_id ?? "");
      }
      if (!id) return NextResponse.json({ error: "no voice on agent" }, { status: 404 });
      const v = await get("/v1/voices/" + id);
      return NextResponse.json({ voice: redact(v) });
    }

    if (body?.op === "apply") {
      if (body.voiceId && !/^[A-Za-z0-9]+$/.test(body.voiceId))
        return NextResponse.json({ error: "bad voiceId" }, { status: 400 });
      const model =
        body.model && MODELS.includes(body.model)
          ? body.model
          : "eleven_v3_conversational";
      const format =
        body.format && FORMATS.includes(body.format) ? body.format : "pcm_24000";
      const isV3 = model === "eleven_v3_conversational";

      const tts: Record<string, unknown> = {
        // v3 is the expressive model, and expressive_mode is silently ignored
        // on anything else - flash_v2 was quietly cancelling the one setting
        // the ElevenLabs track exists to provide.
        model_id: model,
        agent_output_audio_format: format,
        expressive_mode: bool(body.expressive) ?? isV3,
        /**
         * a.22 - phoneme tags are a v2-family feature. v3 steers with audio
         * tags instead, and leaving the v2 switch on while running v3 asks
         * the synthesiser to honour markup the model does not emit. Default
         * follows the model rather than staying pinned true.
         */
        enable_phoneme_tags: bool(body.phonemeTags) ?? !isV3,
        // v3 reads stability as three steps: 0 creative / 0.5 natural /
        // 1 robust. Natural is the register s18-s21 tuned for.
        stability: num(body.stability, 0, 1) ?? 0.5,
        similarity_boost: num(body.similarity, 0, 1) ?? 0.8,
        speed: num(body.speed, 0.7, 1.2) ?? 1,
        // Let ElevenLabs normalise numbers, dates and times natively instead
        // of appending instructions to the system prompt. She reads a calendar
        // aloud all day; "3:30" should not arrive as "three colon thirty".
        text_normalisation_type: "elevenlabs",
      };
      if (body.voiceId) tts.voice_id = body.voiceId;

      const eagerness =
        typeof body.eagerness === "string" && EAGERNESS.includes(body.eagerness)
          ? body.eagerness
          : "eager";
      const turn: Record<string, unknown> = {
        // The council's "predictive end-of-turn" seat, shipped as a switch:
        // draft during the silence instead of after it.
        speculative_turn: bool(body.speculativeTurn) ?? true,
        turn_timeout: num(body.turnTimeout, 3, 30) ?? 10,
        // a.23: six of the 8.7 seconds the Owner waited on 8/18 were the agent
        // deciding they had finished talking. Eager trades a little
        // interruption risk for that six seconds.
        turn_eagerness: eagerness,
        turn_model: "turn_v3",
        // If the turn times out with nothing transcribed, try the audio again
        // rather than answering a blank.
        retranscribe_on_turn_timeout: true,
        soft_timeout_config: {
          timeout_seconds: bool(body.fillers) === false ? -1 : 2.5,
          message: FILLERS[0],
          additional_soft_timeout_messages: FILLERS.slice(1),
          use_llm_generated_message: false,
          randomize_fillers: true,
          max_soft_timeouts_per_generation: 2,
          disable_until_first_user_message: true,
        },
      };

      const agent: Record<string, unknown> = {};
      if (typeof body.firstMessage === "string" && body.firstMessage.length <= 200)
        agent.first_message = body.firstMessage;

      const patch: Record<string, unknown> = {
        conversation_config: {
          tts,
          // 16 kHz up is deliberate - Scribe is trained there, so a wider
          // uplink buys nothing but cellular data. Down is the format above
          // and MUST stay equal to EL_OUT_RATE in src/lib/agents.ts.
          asr: {
            user_input_audio_format: "pcm_16000",
            quality: "high",
            // scribe_realtime is the only non-deprecated provider; state it
            // explicitly so a future partial patch cannot drift it silently -
            // which is how the agent was migrated onto v2 without anyone
            // noticing that the Owner's transcripts had fallen apart.
            provider: "scribe_realtime",
            keywords: KEYWORDS,
          },
          turn,
          conversation: {
            // Blank agents default to chat mode (text_only) - the silent-voice
            // bug of s21. Voice agents must have it off.
            text_only: false,
            client_events: CLIENT_EVENTS,
            max_duration_seconds: 900,
          },
          ...(Object.keys(agent).length ? { agent } : {}),
        },
        platform_settings: {
          auth: { enable_auth: true },
        },
      };

      const r = await fetch(API + "/v1/convai/agents/" + agentId, {
        method: "PATCH",
        headers: H,
        body: JSON.stringify(patch),
      });
      const out = r.ok ? await r.json() : { detail: (await r.text()).slice(0, 400) };
      return NextResponse.json({ ok: r.ok, status: r.status, applied: { model, format }, result: redact(out) });
    }

    return NextResponse.json({ error: "unknown op" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "setup failed" },
      { status: 500 }
    );
  }
}
