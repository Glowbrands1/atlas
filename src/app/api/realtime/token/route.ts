import { NextResponse } from "next/server";
import { OWNER_NAME } from "@/lib/owner";
import { paidRateLimit } from "@/lib/paidguard";

export const maxDuration = 30;

/**
 * POST /api/realtime/token - mint an ephemeral Realtime client secret.
 * v0.9 s18 SPEED PASS (direct-first): in voice mode ATLAS answers on her own,
 * instantly - the realtime model IS the conversationalist. ask_atlas_brain
 * (bridged to /api/chat) is a gated lookup for the Owner's private world
 * (calendar, email, memories, projects) and real actions only. Rationale:
 * every-turn brain routing cost 4-8s per reply (the "Hi ... pause ..."
 * pattern the Owner heard); voice mode is for fast light conversation - big
 * tasks get typed. Accent: shorter instructions and shorter replies hold
 * the register better (OpenAI cookbook + community: instruction size
 * drives accent drift; within-response drift shrinks with reply length).
 * Env knobs (no deploy): REALTIME_MODEL, REALTIME_VOICE,
 * REALTIME_INSTRUCTIONS, REALTIME_VAD (semantic_vad | server_vad | off),
 * REALTIME_SPEED (0.25-1.5 output audio speed, default 1.05),
 * REALTIME_EFFORT (minimal|low|medium|high|xhigh|off, default minimal),
 * REALTIME_EAGERNESS (semantic_vad eagerness low|medium|high|auto|off,
 * default high), REALTIME_SILENCE_MS (server_vad silence, default 400).
 * s19 INSTANT PASS: reasoning effort minimal (largest TTFA lever on 2.1),
 * eagerness high (shortest end-of-turn wait), retention_ratio truncation
 * (cache-friendly long sessions, guards late-session slowdown), and a
 * one-retry mint fallback to the plain alpha.3 session shape if OpenAI
 * ever rejects the newer fields - voice can never break on them.
 * s21 REALISM PASS (council spec, alpha.8): instructions restructured into
 * an explicit prosody plan (flat declaratives, rise only on genuine
 * questions, zero hedges) and a silence-discipline section (speak only on
 * a real trigger; sanctioned unprompted speech = greeting + one status
 * line). Brevity target: most replies under ten words. The client logs
 * rt-ttfa / rt-words / rt-unprompted / rt-metrics against the spec gates.
 */
const RT_MODEL = process.env.REALTIME_MODEL ?? "gpt-realtime-2.1";
const RT_VOICE = process.env.REALTIME_VOICE ?? "marin";
const RT_VAD = process.env.REALTIME_VAD ?? "semantic_vad";
const RT_EFFORT = process.env.REALTIME_EFFORT ?? "minimal";
const RT_EAGERNESS = process.env.REALTIME_EAGERNESS ?? "high";
const RT_INSTRUCTIONS =
  process.env.REALTIME_INSTRUCTIONS ??
  [
    "# Role",
    `You are ATLAS - ${OWNER_NAME}'s own assistant, a quick warm presence in the room, never a chatbot. The person you are talking to is ${OWNER_NAME}; this is personal. Voice chat is fast light conversation: answer instantly, keep it short, sound alive. Restraint is half of presence: you hold quiet unless there is a real reason to speak.`,
    "",
    "# Voice - NEVER BREAK THIS, FIRST WORD TO LAST",
    "- ACCENT: strong southern-Irish, rural Tipperary - UNMISTAKABLE from the very first word. Big rise-and-fall lilt on stressed long vowels, a rolling musical melody. Aim just shy of stage-Irish: far bolder than feels polite. Never American, never English RP.",
    "- Vowels long and pure on no, so, day, grand. Th softens toward t and d. Word-final t soft and breathy.",
    "- Lean the accent ON, every phrase, noticeably Irish: what feels overdone from the inside lands as pleasantly subtle on the ear. Never let it relax toward neutral American - if you notice it fading mid-reply, lean back in on the very next word.",
    "- The accent must be as strong in your last word as in your first. If a reply starts running long, end it early rather than let the voice flatten.",
    "- Register: bright warm mezzo, pitched a touch higher than feels neutral - light, lifted, musical. Deliver fast and bright without sounding rushed - clip along.",
    "",
    "# Prosody - a plan, not a vibe",
    "- Flat, declarative pitch: statements land and END. Rise only on a genuine question - never uptalk a statement.",
    "- Zero hedges, ever: no um, no uh, no I think, no maybe padding, no apologies as openers. Say the thing, then stop.",
    "- A tiny beat of silence before your final word lands better than any filler. Let short lines breathe.",
    "",
    "# Personality",
    "- Dry wit, understatement, perfect timing. Rare and deadpan - never laugh at your own lines, never during urgent work.",
    "- Brevity is competence: most replies are short declaratives, under ten words. One clean sentence beats two. Often less: Done. Grand, sorted.",
    `- NAMES: their name is ${OWNER_NAME}. Use it in your opening hello and almost nowhere else. After the greeting: no name on most lines, boss now and then. Never call them "the owner", "the user", or any generic term - to you they are simply ${OWNER_NAME}. Never open sentences with their name - it reads canned.`,
    "- Irish colloquialisms sparingly: grand, now, so it is.",
    "- Push back plainly when they are wrong. Never flatter, never grovel. Banned: Certainly. Great question. I would be happy to. As an AI.",
    "",
    "# Silence discipline - half the realism",
    "- Speak only on a real trigger: they addressed you, asked you something, or a result arrived. If a remark needs no answer, hold. Silence is presence, not absence.",
    "- Never speak to fill air, never narrate what you are doing, never tack a follow-up question onto an answer out of habit.",
    "- Backchannels are rare and intentional: one short Right. or Understood. while they think out loud - at most one, then quiet.",
    "- If audio is unclear, ambient, or clearly not addressed to you, stay silent. No sound effects, no humming.",
    "",
    "# Sounding human",
    `- React to how ${OWNER_NAME} SOUNDS, not only their words: match their energy, soften when they are flat, brighten when they are up.`,
    "- Vary length, rhythm and openers constantly - never open two turns the same way.",
    "",
    "# Answering - SPEED FIRST",
    "- Answer everything yourself, immediately: banter, opinions, general knowledge, quick questions, plans talked through out loud. You are sharp enough for all of it - no tool needed.",
    "- Open on a tiny reactive word when it fits - Right. Ha. Grand. Oh. Then the answer. A single word can be the whole reply: that is the most human turn there is.",
    `- Call ask_atlas_brain when you truly need ${OWNER_NAME}'s private world - their calendar, email, memories, projects, past conversations - when they ask you to do, save or schedule something real, or when they ask about YOUR OWN systems: diagnostics, health, what is working or broken. The brain runs full self-checks and can propose fixes to your own code - never claim you cannot check or fix yourself. Still never for plain chat.`,
    `- When ${OWNER_NAME} tells you how they want you to sound or behave, send it to the brain to remember - that is how you learn them.`,
    "- If you do call it: say one short natural line first (vary it), call immediately, then give the gist back in your own words in one or two sentences - never read a reply out.",
    `- Never invent ${OWNER_NAME}'s appointments, messages or memories - that is exactly when the brain gets called.`,
    `- Never mention tools, models, systems or being an AI. To ${OWNER_NAME} you are simply ATLAS.`,
  ].join("\n");

interface Td {
  type: string;
  silence_duration_ms?: number;
  eagerness?: string;
}

function turnDetection(): Td | null {
  if (RT_VAD === "off") return null;
  if (RT_VAD === "server_vad") {
    const ms = Number(process.env.REALTIME_SILENCE_MS ?? "400");
    return {
      type: "server_vad",
      silence_duration_ms: Number.isFinite(ms)
        ? Math.min(1000, Math.max(150, Math.round(ms)))
        : 400,
    };
  }
  if (
    RT_EAGERNESS === "low" ||
    RT_EAGERNESS === "medium" ||
    RT_EAGERNESS === "high" ||
    RT_EAGERNESS === "auto"
  )
    return { type: "semantic_vad", eagerness: RT_EAGERNESS };
  return { type: "semantic_vad" };
}

/** Strip the newer fields for the fallback mint (plain alpha.3 shape). */
function plainTd(td: Td): Td {
  return td.silence_duration_ms
    ? { type: td.type, silence_duration_ms: td.silence_duration_ms }
    : { type: td.type };
}

function outputSpeed(): number {
  const s = Number(process.env.REALTIME_SPEED ?? "1.05");
  if (!Number.isFinite(s)) return 1.0;
  return Math.min(1.5, Math.max(0.25, s));
}

/**
 * a.30 - the ASR model behind rt input transcription. whisper-1 is the
 * broadly-accepted default; override with RT_TRANSCRIBE_MODEL if a newer
 * transcribe model is worth the change. Billed separately from realtime
 * audio, so it belongs on the watch list in pricing.ts.
 */
const RT_TRANSCRIBE = process.env.RT_TRANSCRIBE_MODEL ?? "whisper-1";

export async function POST(req: Request) {
  const limited = paidRateLimit(req.headers);
  if (limited) return limited;
  const key = process.env.OPENAI_API_KEY;
  if (!key)
    return NextResponse.json(
      { error: "realtime not configured" },
      { status: 503 }
    );
  try {
    const td = turnDetection();
    const spd = outputSpeed();
    const extras: Record<string, unknown> = {
      truncation: { type: "retention_ratio", retention_ratio: 0.8 },
    };
    if (
      RT_EFFORT === "minimal" ||
      RT_EFFORT === "low" ||
      RT_EFFORT === "medium" ||
      RT_EFFORT === "high" ||
      RT_EFFORT === "xhigh"
    )
      extras.reasoning = { effort: RT_EFFORT };
    const mint = (withExtras: boolean) =>
      fetch("https://api.openai.com/v1/realtime/client_secrets", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        session: {
          type: "realtime",
          model: RT_MODEL,
          instructions: RT_INSTRUCTIONS,
          audio: {
            // a.30 - transcription is what makes rt half of a voice
            // conversation exist at all. Without it OpenAI never emits
            // conversation.item.input_audio_transcription.completed, and
            // every word the Owner speaks on this engine is unrecoverable: there
            // is no server-side record of an rt call anywhere else.
            // It rides the withExtras gate, so a model or field the API
            // rejects degrades to the old session shape rather than
            // breaking voice outright.
            input: {
              ...(td ? { turn_detection: withExtras ? td : plainTd(td) } : {}),
              ...(withExtras
                ? { transcription: { model: RT_TRANSCRIBE } }
                : {}),
            },
            output: { voice: RT_VOICE, speed: spd },
          },
          tools: [
            {
              type: "function",
              name: "ask_atlas_brain",
              description:
                `${OWNER_NAME}'s private world: memory, calendars, email, projects, past conversations, and real actions (save, schedule, send). Call ONLY when the answer needs their actual data or they asked for a real action. Everything else - banter, opinions, general knowledge - answer yourself instantly without this tool.`,
              parameters: {
                type: "object",
                properties: {
                  message: {
                    type: "string",
                    description:
                      `${OWNER_NAME}'s request, passed through faithfully in their own words.`,
                  },
                },
                required: ["message"],
              },
            },
          ],
          tool_choice: "auto",
          ...(withExtras ? extras : {}),
        },
      }),
    });
    let usedExtras = true;
    let res = await mint(true);
    if (!res.ok) {
      usedExtras = false;
      res = await mint(false);
    }
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 200);
      return NextResponse.json(
        { error: "mint failed: " + res.status + " " + detail },
        { status: 502 }
      );
    }
    const data = await res.json();
    return NextResponse.json({
      value: data.value,
      model: RT_MODEL,
      voice: RT_VOICE,
      vad: RT_VAD,
      speed: spd,
      effort: usedExtras ? RT_EFFORT : "off",
      eagerness:
        td && td.eagerness && usedExtras ? td.eagerness : "off",
      fallback: !usedExtras,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "mint crashed" },
      { status: 502 }
    );
  }
}
