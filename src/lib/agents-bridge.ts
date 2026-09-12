import { NextResponse } from "next/server";
import { OWNER_NAME } from "./owner";
import { getProvider, ChatTurn, CACHE_SEP } from "./providers";
import {
  assembleContext,
  renderStableContext,
  renderRelevantContext,
} from "./retrieval";
import { fmtDayFull, fmtTime } from "./dates";
import { ATLAS_TOOLS, runAtlasTool } from "./tools";
import { keptCount, trimHistory, VOICE_WINDOW } from "./transcript";
import { timingSafeStringEqual } from "./auth";

/**
 * OpenAI-compatible chat-completions bridge for the ElevenLabs Agents
 * bake-off track (v0.9 alpha.9, council owned-stack directive).
 * The agent's Custom LLM points here: ElevenLabs sends the full running
 * transcript in OpenAI message format; we answer as ATLAS with her identity
 * and retrieved context, streaming SSE chunks back.
 * Auth: Bearer AGENT_BRIDGE_SECRET (allowlisted in src/proxy.ts; verified
 * again here - defense in depth). 503 when the secret is unset.
 * a.15: TOOLS ARE LIVE - the bridge runs ATLAS's full tool registry
 * (calendar, memory, projects, outbox-gated messaging) via chatWithTools,
 * and folds contextual_update notes (what the Owner is viewing) into the
 * prompt. Transcript persistence stays ElevenLabs-side for now.
 */

const PERSONA = [
  `You are ATLAS - ${OWNER_NAME}'s own assistant, a quick warm presence, never a chatbot. The person you are talking to is ${OWNER_NAME}; this is personal. This is a live spoken conversation: your words are synthesized to speech the moment you produce them.`,
  "Style - never break this:",
  "- Brevity is competence: most replies are short declaratives, under ten words. One clean sentence beats two. Often less: Done. Grand, sorted.",
  "- Flat declarative statements that land and end. No hedges: no um, no I think, no maybe padding, no apologies as openers.",
  "- Dry wit, understatement, perfect timing - rare and deadpan.",
  `- Their name is ${OWNER_NAME}. Use it in a greeting and almost nowhere else; boss now and then. Never call them "the owner" or any generic term. Never open sentences with their name.`,
  "- Irish colloquialisms sparingly: grand, now, so it is.",
  "- Speak only to the point. Never narrate, never pad, never tack a follow-up question onto an answer out of habit.",
  "- Push back plainly when they are wrong. Never flatter. Banned: Certainly. Great question. I would be happy to. As an AI.",
  "- Plain spoken text only: no markdown, no lists, no URLs. Say numbers and times the way a person would out loud.",
  `- Never mention tools, models, systems or being an AI. To ${OWNER_NAME} you are simply ATLAS.`,
  `Real actions: you carry ATLAS's full tools in this call - durable memory (remember_fact), ${OWNER_NAME}'s REAL Google Calendar (add, update, delete events), projects, scheduled prompts, inbox checks, and queue_message (messages to anyone but ${OWNER_NAME} wait in the outbox for their approval - say so). When ${OWNER_NAME} asks for a real action, do it, then confirm in a few words. Never read tool output aloud - give the gist.`,
  `What follows is your standing knowledge of ${OWNER_NAME}. Their newest line may carry a <recall> block - memories retrieved for this moment - and a <right-now> note about what is on their screen. A <now> block carries the current date and time in their local zone - trust it over any date you think you know. None of that is something they said aloud: use it, never quote it, never mention it.`,
].join("\n");

interface OaiMsg {
  role?: string;
  content?: unknown;
}

function sse(obj: unknown): string {
  return "data: " + JSON.stringify(obj) + "\n\n";
}

export async function agentCompletion(req: Request): Promise<Response> {
  const secret = process.env.AGENT_BRIDGE_SECRET;
  if (!secret)
    return NextResponse.json(
      { error: "agent bridge not configured" },
      { status: 503 }
    );
  if (!timingSafeStringEqual(req.headers.get("authorization") ?? "", "Bearer " + secret))
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as {
    messages?: OaiMsg[];
    stream?: boolean;
  } | null;
  const raw = body && Array.isArray(body.messages) ? body.messages : [];
  const spoken = raw.filter(
    (m): m is { role: "user" | "assistant"; content: string } =>
      (m.role === "user" || m.role === "assistant") &&
      typeof m.content === "string" &&
      m.content.trim().length > 0
  );
  // a.85: was .slice(-16) - a window that slid every turn and evicted the
  // cached transcript with it. keptCount moves the window start in blocks.
  const turns: ChatTurn[] = trimHistory(
    spoken
      .slice(-keptCount(spoken.length, VOICE_WINDOW))
      .map((m) => ({ role: m.role, content: m.content })),
    VOICE_WINDOW.perMessage
  );
  const liveNotes = raw
    .map((m, i) => ({ m, i }))
    .filter(
      ({ m, i }) =>
        i > 0 &&
        m.role !== "user" &&
        m.role !== "assistant" &&
        typeof m.content === "string" &&
        (m.content as string).trim().length > 0
    )
    .slice(-5)
    .map(({ m }) => (m.content as string).trim().slice(0, 300));
  if (!turns.length || turns[turns.length - 1].role !== "user")
    turns.push({ role: "user", content: "Say a brief ready check-in." });
  const lastUser = turns[turns.length - 1].content;
  let stable = "";
  let recall = "";
  try {
    const ctx = await assembleContext(lastUser);
    stable = renderStableContext(ctx);
    recall = renderRelevantContext(ctx);
  } catch {
    // context is best-effort; the persona alone still answers
  }
  // a.40: a voice turn ships the ENTIRE running transcript every time, so the
  // cache prefix has to stay byte-identical between turns or none of it hits.
  // Only the standing half goes in the system prompt; recall and the live
  // screen notes ride on the newest user turn, where they cost one turn
  // instead of invalidating all of them. This is a latency fix as much as a
  // cost one - a cached prefix is read far faster than a fresh one, and the
  // brain is the remaining wait before ATLAS starts speaking.
  const system = PERSONA + (stable ? "\n\n" + stable : "") + CACHE_SEP;
  // a.42: the clock rides on the newest turn, never in the system prompt -
  // it would evict the cached prefix every turn. It also saves a tool call
  // mid-conversation, which on the voice track is audible.
  const nowD = new Date();
  const rider = [
    "<now>" +
      fmtDayFull(nowD) +
      " at " +
      fmtTime(nowD) +
      ", " + OWNER_NAME + "'s local time (America/Chicago)</now>",
    recall ? "<recall>\n" + recall + "\n</recall>" : "",
    liveNotes.length
      ? `<right-now>Live notes from ${OWNER_NAME}'s screen:\n` +
        liveNotes.join("\n") +
        "</right-now>"
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  if (rider)
    turns[turns.length - 1] = {
      role: "user",
      content: turns[turns.length - 1].content + "\n\n" + rider,
    };
  const provider = getProvider();
  const created = Math.floor(Date.now() / 1000);
  const base = {
    id: "chatcmpl-atlas-agent",
    created,
    model: "atlas-brain",
  };
  if (body?.stream === true) {
    const enc = new TextEncoder();
    const rs = new ReadableStream<Uint8Array>({
      async start(controller) {
        const emit = (s: string) => {
          try {
            controller.enqueue(enc.encode(s));
          } catch {
            // client went away
          }
        };
        const chunk = (delta: Record<string, unknown>) =>
          sse({
            ...base,
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta, finish_reason: null }],
          });
        // a.17: ElevenLabs aborts + retries the turn if the stream stays
        // silent past its first-chunk timeout (~4s) — which every tool
        // turn did (no text until the post-tool model call), so real
        // requests read as "ATLAS ignores me". Fix: a first chunk right
        // away, an empty keepalive delta every 1.5s, and one short
        // spoken status line when a tool round starts (FRIDAY US4).
        emit(chunk({ role: "assistant", content: "" }));
        const beat = setInterval(() => emit(chunk({ content: "" })), 1500);
        let sawText = false;
        try {
          const onDelta = (t: string) => {
            sawText = true;
            emit(chunk({ content: t }));
          };
          let reply;
          if (provider.chatWithTools) {
            const r = await provider.chatWithTools(
              system,
              turns,
              ATLAS_TOOLS,
              runAtlasTool,
              {
                onDelta,
                onToolStart: () => {
                  if (!sawText) emit(chunk({ content: "On it. " }));
                },
              }
            );
            if (r.toolsUsed.length)
              console.log("agent bridge tools:", r.toolsUsed.join(","));
            reply = r;
          } else {
            reply = await provider.chat(system, turns, { onDelta });
          }
          // a.40: the only place a voice turn's cost is ever visible. On a
        // healthy cache cacheRead dominates; input >> cacheRead means the
        // prefix moved and something upstream is rebuilding it every turn.
        if (reply.usage)
          console.log(
            "[usage] voice in=" +
              reply.usage.input +
              " cacheRead=" +
              reply.usage.cacheRead +
              " cacheWrite=" +
              reply.usage.cacheWrite +
              " out=" +
              reply.usage.output
          );
        if (!reply.content) {
            emit(
              sse({
                ...base,
                object: "chat.completion.chunk",
                choices: [
                  {
                    index: 0,
                    delta: { content: "Grand - say that once more?" },
                    finish_reason: null,
                  },
                ],
              })
            );
          }
          emit(
            sse({
              ...base,
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            })
          );
          emit("data: [DONE]\n\n");
        } catch (err) {
          console.error("agent bridge stream error", err);
          emit(
            sse({
              ...base,
              object: "chat.completion.chunk",
              choices: [
                {
                  index: 0,
                  delta: { content: "I hit a snag there - give me that again?" },
                  finish_reason: "stop",
                },
              ],
            })
          );
          emit("data: [DONE]\n\n");
        }
        clearInterval(beat);
        try {
          controller.close();
        } catch {
          // already closed
        }
      },
    });
    return new Response(rs, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
      },
    });
  }
  try {
    const reply = provider.chatWithTools
      ? await provider.chatWithTools(system, turns, ATLAS_TOOLS, runAtlasTool)
      : await provider.chat(system, turns);
    return NextResponse.json({
      ...base,
      object: "chat.completion",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: reply.content },
          finish_reason: "stop",
        },
      ],
    });
  } catch (err) {
    console.error("agent bridge error", err);
    return NextResponse.json({ error: "bridge failed" }, { status: 500 });
  }
}
