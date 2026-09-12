"use client";

import { OWNER_NAME } from "./owner";

/**
 * v0.9 realtime speech-to-speech voice layer (default-on since alpha.5).
 * gpt-realtime over WebRTC is ATLAS's voice; the Claude brain stays canonical:
 * the model function-calls ask_atlas_brain and we bridge it to /api/chat.
 * ?rt=0 sets a sticky localStorage opt-out; ?rt=1 re-enables. The v0.8
 * pipeline remains the automatic fallback on rt failure.
 * s21 REALISM PASS (council spec, alpha.8): the session measures itself so
 * FRIDAY verdicts are numbers, not vibes:
 * - rt-mute: barge-in local mute latency (same-tick target)
 * - rt-ttfa: end-of-user-speech to first output audio, per reply
 * - rt-words: words per ATLAS reply (brevity gate: 80% at 10 words or fewer)
 * - rt-unprompted: ATLAS speech with no user turn and no sanction (the greeting
 *   and the single watchdog status line are the only sanctioned cases)
 * - rt-metrics: end-of-session summary (ttfa p50/p95, brevity %, unprompted)
 * Earlier passes (s17-s20) unchanged in behavior: instant local mute on
 * barge-in, ONE status line per brain call + onBusy orb pulse, accent re-pin
 * every 4 responses, token prefetch, parallel token+mic, greeting on open.
 */

export interface RtHooks {
  vlog: (stage: string, detail?: string) => void;
  getConversationId: () => number | null;
  setConversationId: (id: number) => void;
  /** a.15: one short line describing what the Owner is looking at right now */
  getPageContext?: () => string;
  onState: (s: "connecting" | "live" | "closed") => void;
  onBusy?: (busy: boolean) => void;
  onSpeaking?: (speaking: boolean) => void;
  /** a.17: live mic RMS so the dock ring can pulse while ATLAS hears the Owner */
  onLevel?: (rms: number) => void;
}

interface RtEvent {
  type?: string;
  error?: { message?: string };
  /** a.30: user-side ASR result, once transcription is on in the mint. */
  transcript?: string;
  response?: {
    output?: Array<{
      type?: string;
      name?: string;
      call_id?: string;
      arguments?: string;
      content?: Array<{ type?: string; transcript?: string }>;
    }>;
  };
}

let pc: RTCPeerConnection | null = null;
let dc: RTCDataChannel | null = null;
let mic: MediaStream | null = null;
let audioEl: HTMLAudioElement | null = null;
let active = false;
let responseActive = false;
let queuedCreate = false;
let doneCount = 0;
let curHooks: RtHooks | null = null;
// a.19: silent mic tap so the dock ring pulses on rt too. The Owner asked for the
// ring in a.17 and it only ever worked on the ElevenLabs track, which made
// the A/B unfair - one engine looked alive while listening and the other
// looked asleep. Nothing here touches the WebRTC send path; the mic stream
// is merely read a second time and the gain is pinned to zero so not one
// sample of it is ever audible.
let lvlCtx: AudioContext | null = null;
let lvlSrc: MediaStreamAudioSourceNode | null = null;
let lvlProc: ScriptProcessorNode | null = null;
let lvlGain: GainNode | null = null;

function startLevelTap(hooks: RtHooks) {
  if (!mic || !hooks.onLevel) return;
  try {
    if (!lvlCtx || lvlCtx.state === "closed") lvlCtx = new AudioContext();
    if (lvlCtx.state === "suspended") lvlCtx.resume().catch(() => {});
    lvlSrc = lvlCtx.createMediaStreamSource(mic);
    lvlProc = lvlCtx.createScriptProcessor(2048, 1, 1);
    lvlGain = lvlCtx.createGain();
    lvlGain.gain.value = 0;
    lvlProc.onaudioprocess = (e) => {
      e.outputBuffer.getChannelData(0).fill(0);
      const f = e.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
      hooks.onLevel?.(Math.sqrt(sum / f.length));
    };
    lvlSrc.connect(lvlProc);
    lvlProc.connect(lvlGain);
    lvlGain.connect(lvlCtx.destination);
    hooks.vlog("rt-level", lvlCtx.sampleRate + "Hz");
  } catch (err) {
    // The ring is decoration - it must never take the voice loop down.
    hooks.vlog("rt-level-fail", err instanceof Error ? err.name : "?");
  }
}

function stopLevelTap() {
  if (lvlProc) lvlProc.onaudioprocess = null;
  try {
    lvlSrc?.disconnect();
    lvlProc?.disconnect();
    lvlGain?.disconnect();
  } catch {
    // already disconnected
  }
  lvlSrc = null;
  lvlProc = null;
  lvlGain = null;
  lvlCtx?.close().catch(() => {});
  lvlCtx = null;
}

// -- FRIDAY realism metrics (council spec, s21). Logging must never break
// the voice loop: every metric write is plain arithmetic on local state. --
let mEotAt = 0; // performance.now() at input_audio_buffer.speech_stopped
let mUserTurn = false; // a user turn preceded the next response
let mAnswerNext = false; // next response.create is a brain-answer follow-up
let mSanctionNext = false; // next response.create is sanctioned unprompted
let mTtfas: number[] = [];
let mWords: number[] = [];
let mUnprompted = 0; // unsanctioned unprompted responses (gate: 0)
let mSanctioned = 0; // greeting + watchdog status lines
let mBrainCalls = 0;

function resetMetrics() {
  mEotAt = 0;
  mUserTurn = false;
  mAnswerNext = false;
  mSanctionNext = false;
  mTtfas = [];
  mWords = [];
  mUnprompted = 0;
  mSanctioned = 0;
  mBrainCalls = 0;
}

/**
 * Nearest-rank-from-floor percentile. Exported since a.69 because agents.ts
 * carried a byte-identical private copy: the whole point of these numbers is
 * that the two engines are compared on IDENTICAL measures, and two copies of
 * the definition is a bake-off that can silently start comparing different
 * things. One definition, one test.
 */
export function pctile(arr: number[], p: number): number {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

function emitMetrics(hooks: RtHooks | null) {
  if (!hooks) return;
  if (!mTtfas.length && !mWords.length && !mUnprompted && !mSanctioned) return;
  const brief = mWords.filter((w) => w <= 10).length;
  const brevity = mWords.length
    ? Math.round((100 * brief) / mWords.length)
    : 0;
  hooks.vlog(
    "rt-metrics",
    "ttfa p50:" +
      pctile(mTtfas, 50) +
      "ms p95:" +
      pctile(mTtfas, 95) +
      "ms brevity:" +
      brevity +
      "% (" +
      mWords.length +
      " turns) unsanctioned:" +
      mUnprompted +
      " sanctioned:" +
      mSanctioned +
      " brain:" +
      mBrainCalls
  );
  postSessionMetrics({
    engine: "rt",
    turns: mWords.length,
    ttfaP50: pctile(mTtfas, 50),
    ttfaP95: pctile(mTtfas, 95),
    brevity,
    unprompted: mUnprompted,
    sanctioned: mSanctioned,
    brainCalls: mBrainCalls,
  });
}

/**
 * a.19: park the session summary in Postgres as well as the ring buffer, so
 * the ElevenLabs-vs-built-in verdict can be settled on numbers that survive
 * a serverless instance dying. Fire-and-forget: a failed metric must never
 * be something the Owner notices.
 */
export function postSessionMetrics(metrics: Record<string, unknown>): void {
  try {
    fetch("/api/voicelog", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ metrics }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // never throw out of a teardown path
  }
}

/**
 * a.30 - VOICE TRANSCRIPTS.
 *
 * Everything said aloud lands in the same conversations/messages tables as
 * typed chat. One place to search; one set of queries; the evolve pass is a
 * filter away rather than a migration away (see LEARN_FROM_VOICE).
 *
 * The buffer lives in this module rather than in either engine on purpose.
 * agents.ts already imports from here, and a mid-call ElevenLabs -> rt
 * failover must not split one call into two conversations: the session id
 * survives the handover, so both halves land in the same row.
 *
 * Batched deliberately. One POST per turn would put a network round trip in
 * the latency path that Priority 1 of the roadmap exists to shrink.
 */
const TURN_FLUSH_MS = 5000;
/** A voice-off that is really a failover restarts within a second. */
const SESSION_GRACE_MS = 8000;

interface VoiceTurn {
  role: "user" | "assistant";
  text: string;
  at: string;
}

let vSession = "";
let vEngine: "el" | "rt" = "rt";
let vExternal: string | null = null;
let vBuf: VoiceTurn[] = [];
/** Retained across flushes, purely so a cold resume can hand back the thread. */
let vAll: VoiceTurn[] = [];
let vTimer: ReturnType<typeof setInterval> | null = null;
let vEndTimer: ReturnType<typeof setTimeout> | null = null;
let vBound = false;

/** Open a voice conversation, or re-enter the open one after a failover. */
export function voiceSessionStart(engine: "el" | "rt"): void {
  if (vEndTimer) {
    clearTimeout(vEndTimer);
    vEndTimer = null;
  }
  vEngine = engine;
  if (!vSession) {
    vSession =
      "vc_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    vExternal = null;
    vBuf = [];
    vAll = [];
  }
  if (!vTimer) vTimer = setInterval(() => voiceFlush(false), TURN_FLUSH_MS);
  if (!vBound && typeof window !== "undefined") {
    vBound = true;
    // The tab can die with no teardown running at all. sendBeacon is the
    // only thing that reliably survives pagehide, and it carries the
    // atlas_session cookie, which the proxy gate requires.
    window.addEventListener("pagehide", () => voiceFlush(true));
  }
}

/** The ElevenLabs conv_... id for this call, once the agent hands it over. */
export function voiceExternalId(id: string): void {
  if (id && !vExternal) vExternal = id;
}

/** Buffer one spoken turn. Empty and whitespace-only turns are dropped. */
/**
 * a.123: the Voice page shows what was just said. Listeners are notified of
 * every turn both engines log through voiceTurn(); returns an unsubscribe.
 */
const turnListeners = new Set<(role: "user" | "assistant", text: string) => void>();
export function onVoiceTurn(cb: (role: "user" | "assistant", text: string) => void): () => void {
  turnListeners.add(cb);
  return () => {
    turnListeners.delete(cb);
  };
}

export function voiceTurn(role: "user" | "assistant", text: string): void {
  const t = (text || "").trim();
  if (!vSession || !t) return;
  const turn = { role, text: t.slice(0, 8000), at: new Date().toISOString() };
  vBuf.push(turn);
  vAll.push(turn);
  if (vAll.length > 60) vAll.splice(0, vAll.length - 60);
  if (vBuf.length >= 24) voiceFlush(false);
  for (const cb of turnListeners) {
    try {
      cb(role, turn.text);
    } catch {}
  }
}

/** Flush the buffer. pagehide=true is the pagehide path. */
export function voiceFlush(pagehide: boolean): void {
  if (!vSession || !vBuf.length) return;
  const turns = vBuf;
  vBuf = [];
  const body = JSON.stringify({
    op: "turn",
    sessionId: vSession,
    engine: vEngine,
    externalId: vExternal,
    turns,
  });
  // Anything that fails goes back on the front of the buffer; the next
  // tick tries again. Losing a transcript is acceptable, losing the call
  // because a transcript failed is not.
  try {
    if (pagehide && typeof navigator !== "undefined" && navigator.sendBeacon) {
      const sent = navigator.sendBeacon(
        "/api/voicelog",
        new Blob([body], { type: "application/json" })
      );
      if (!sent) vBuf = turns.concat(vBuf);
      return;
    }
    fetch("/api/voicelog", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => {
      vBuf = turns.concat(vBuf);
    });
  } catch {
    vBuf = turns.concat(vBuf);
  }
}

/**
 * End of call. The close is held for a grace window because a failover
 * stops one engine and starts the other: closing immediately would mint a
 * second session id and cut the conversation in half at the seam.
 */
export function voiceSessionEnd(): void {
  voiceFlush(false);
  if (vEndTimer) clearTimeout(vEndTimer);
  vEndTimer = setTimeout(() => {
    voiceFlush(false);
    if (vTimer) clearInterval(vTimer);
    vTimer = null;
    vEndTimer = null;
    vSession = "";
    vExternal = null;
    vAll = [];
  }, SESSION_GRACE_MS);
}

/**
 * a.30 - the thread, for a cold resume. Two minutes of held pause is the
 * budget (ElevenLabs bills per connected minute), after which the socket
 * goes and the call is rebuilt. She needs to be handed back what was said
 * or she starts the second half as a stranger.
 */
export function voiceRecap(maxChars = 1200): string {
  if (!vAll.length) return "";
  const lines = vAll.map(
    (t) => (t.role === "user" ? OWNER_NAME + ": " : "You: ") + t.text
  );
  let out = "";
  for (let i = lines.length - 1; i >= 0; i--) {
    const next = lines[i] + (out ? "\n" + out : "");
    if (next.length > maxChars) break;
    out = next;
  }
  return out || lines[lines.length - 1].slice(0, maxChars);
}

/**
 * a.30 - PAUSE, rt side. rt is WebRTC, not a websocket, so the uplink is
 * suppressed by disabling the sender track: cheaper and more reliable than
 * tearing it down, and it survives the hold window cleanly. rt has no
 * monthly minute budget, so the hold matters less here - but the behaviour
 * is kept identical so the UI has one story to tell.
 */
let rtPausedFlag = false;
/** Set while WE close the connection on purpose, so onclose does not fail over. */
let rtGoingCold = false;
/** Recap to hand back on the next data channel, set by a cold resume. */
let rtPending = "";

export function rtIsPaused(): boolean {
  return rtPausedFlag;
}

/** True when the hold expired and the connection is gone but the call is not. */
export function rtCold(): boolean {
  return active && !pc;
}

export function rtPause(hooks?: RtHooks): void {
  if (!active || rtPausedFlag) return;
  rtPausedFlag = true;
  if (pc) for (const s of pc.getSenders()) if (s.track) s.track.enabled = false;
  if (audioEl) {
    audioEl.muted = true;
    audioEl.pause();
  }
  hooks?.vlog("rt-pause");
}

export function rtResume(hooks?: RtHooks): void {
  if (!rtPausedFlag) return;
  rtPausedFlag = false;
  if (pc) for (const s of pc.getSenders()) if (s.track) s.track.enabled = true;
  if (audioEl) {
    audioEl.muted = false;
    audioEl.play().catch(() => {});
  }
  hooks?.vlog("rt-resume");
}

/**
 * Drop the connection, keep the call. Deliberately NOT stopRealtime: that
 * ends the voice conversation and would cut the row in half at the seam.
 */
export function rtGoCold(hooks?: RtHooks): void {
  if (!active) return;
  rtGoingCold = true;
  hooks?.vlog("rt-cold", "hold expired");
  teardown();
}

/** a.30: queue the cold-resume recap; sent the moment the channel opens. */
export function rtQueueContext(text: string): void {
  rtPending = text.slice(0, 4000);
}

const PIN_EVERY = 4;
const PIN_TEXT =
  "Reminder: keep the soft rural-Tipperary lilt and the warm, quick register exactly as instructed, first word to last - never drift toward an American or English accent. Flat declarative pitch; rise only on a genuine question. No um, no hedging, no apologies. Keep replies to a sentence or two - often just a few words - vary your openers, and if nothing needs saying, stay silent.";

interface RtToken {
  value: string;
  model?: string;
  voice?: string;
}

let tokCache: RtToken | null = null;
let tokAt = 0;
const TOKEN_FRESH_MS = 480000; // 8 min; minted secrets default to 10 min

async function fetchToken(): Promise<RtToken> {
  const r = await fetch("/api/realtime/token", { method: "POST" });
  if (!r.ok) throw new Error("token " + r.status);
  return (await r.json()) as RtToken;
}

/** Mint the ephemeral token ahead of time so voice-on skips the wait. */
export function prefetchRealtimeToken(): void {
  if (tokCache && Date.now() - tokAt < TOKEN_FRESH_MS) return;
  fetchToken()
    .then((t) => {
      tokCache = t;
      tokAt = Date.now();
    })
    .catch(() => {
      // best effort; startRealtime fetches its own if this missed
    });
}

function send(obj: object): void {
  if (dc && dc.readyState === "open") dc.send(JSON.stringify(obj));
}

export function rtActive(): boolean {
  return active;
}

export function rtEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const q = new URLSearchParams(window.location.search).get("rt");
    if (q === "1") window.localStorage.setItem("atlas-rt", "1");
    if (q === "0") window.localStorage.setItem("atlas-rt", "0");
    return window.localStorage.getItem("atlas-rt") !== "0";
  } catch {
    return false;
  }
}

function teardown() {
  try {
    dc?.close();
  } catch {
    // already closed
  }
  dc = null;
  try {
    pc?.close();
  } catch {
    // already closed
  }
  pc = null;
  if (mic) for (const t of mic.getTracks()) t.stop();
  mic = null;
  if (audioEl) {
    audioEl.pause();
    audioEl.muted = false;
    audioEl.srcObject = null;
  }
  stopLevelTap();
  responseActive = false;
  queuedCreate = false;
  doneCount = 0;
}

export function stopRealtime(hooks?: RtHooks): void {
  active = false;
  rtPausedFlag = false;
  rtGoingCold = false;
  rtPending = "";
  emitMetrics(hooks ?? curHooks);
  curHooks = null;
  teardown();
  voiceSessionEnd();
  hooks?.onState("closed");
}

export async function startRealtime(hooks: RtHooks): Promise<void> {
  teardown(); // never two sessions
  active = true;
  curHooks = hooks;
  rtPausedFlag = false;
  rtGoingCold = false;
  resetMetrics();
  voiceSessionStart("rt");
  hooks.onState("connecting");
  // Born inside the Owner's tap, like the agents track: an AudioContext created
  // after an await is suspended by Chrome's autoplay policy and the ring
  // would sit dead (s21, first live test).
  try {
    lvlCtx = new AudioContext();
    lvlCtx.resume().catch(() => {});
  } catch {
    lvlCtx = null;
  }
  const cached =
    tokCache && Date.now() - tokAt < TOKEN_FRESH_MS ? tokCache : null;
  tokCache = null;
  const [tok, micStream] = await Promise.all([
    cached ? Promise.resolve(cached) : fetchToken(),
    navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    }),
  ]);
  mic = micStream;
  startLevelTap(hooks);
  hooks.vlog(
    "rt-token",
    String(tok.model) + " " + String(tok.voice) + (cached ? " cached" : "")
  );
  if (!active) {
    teardown();
    return;
  }
  pc = new RTCPeerConnection();
  // A media-transport failure does not always close the data channel, which
  // would leave the orb lit on a dead call (dc.onclose is the only other
  // drop detector). Watch the peer connection too and treat a real drop as a
  // closed line so the dock can reset / fail over instead of hanging.
  pc.onconnectionstatechange = () => {
    const st = pc?.connectionState;
    if ((st === "failed" || st === "disconnected") && active && !rtGoingCold) {
      hooks.vlog("rt-conn-drop", st);
      hooks.onState("closed");
    }
  };
  for (const t of mic.getTracks()) pc.addTrack(t, mic);
  pc.ontrack = (e) => {
    hooks.vlog("rt-track");
    if (!audioEl) audioEl = new Audio();
    audioEl.autoplay = true;
    audioEl.srcObject = e.streams[0];
    audioEl.play().catch((err: unknown) => {
      hooks.vlog("rt-play-fail", err instanceof Error ? err.name : "?");
    });
  };
  dc = pc.createDataChannel("oai-events");
  dc.onopen = () => {
    hooks.vlog("rt-open");
    hooks.onState("live");
    // a.30 - a cold resume hands the thread back BEFORE she says anything,
    // so the hello lands with the earlier half of the call already in the
    // conversation instead of as a fresh introduction to someone she was
    // mid-sentence with two minutes ago.
    if (rtPending) {
      send({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "system",
          content: [{ type: "input_text", text: rtPending }],
        },
      });
      rtPending = "";
      hooks.vlog("rt-recap");
    }
    // Speak first: a tiny hello the instant the channel opens, so the
    // session never starts with dead air. Sanctioned unprompted speech.
    mSanctionNext = true;
    send({
      type: "response.create",
      response: {
        instructions:
          `Say one very short in-character hello to ${OWNER_NAME} - a few words at most, their name (${OWNER_NAME}) welcome here and only here, soft Tipperary lilt, different each session. Nothing else, then hold silent.`,
      },
    });
    hooks.vlog("rt-greet");
  };
  dc.onclose = () => {
    // a.30 - a cold pause closes this on purpose. Reading that as a dropped
    // line would fail the call over to the other engine while the Owner is only
    // paused, which is the same wrong answer the deaf watchdog used to give.
    if (active && !rtGoingCold) hooks.onState("closed");
  };
  dc.onmessage = (e) => {
    let msg: RtEvent;
    try {
      msg = JSON.parse(e.data as string) as RtEvent;
    } catch {
      return;
    }
    if (msg.type === "input_audio_buffer.speech_started") {
      const h0 = performance.now();
      hooks.vlog("rt-barge");
      if (audioEl && !audioEl.paused) {
        audioEl.muted = true; // instant local cut; server cancel follows
        hooks.vlog("rt-mute", Math.round(performance.now() - h0) + "ms");
      }
    }
    if (msg.type === "input_audio_buffer.speech_stopped") {
      mEotAt = performance.now();
      mUserTurn = true;
    }
    if (msg.type === "response.created") {
      responseActive = true;
      if (audioEl) audioEl.muted = false;
      if (mUserTurn) {
        mUserTurn = false;
      } else if (mAnswerNext) {
        mAnswerNext = false;
      } else if (mSanctionNext) {
        mSanctionNext = false;
        mSanctioned += 1;
      } else {
        mUnprompted += 1;
        hooks.vlog("rt-unprompted", String(mUnprompted));
      }
    }
    if (msg.type === "output_audio_buffer.started") {
      if (audioEl) audioEl.muted = false;
      if (mEotAt) {
        const d = Math.round(performance.now() - mEotAt);
        mEotAt = 0;
        if (d >= 0 && d <= 60000) {
          mTtfas.push(d);
          hooks.vlog("rt-ttfa", d + "ms");
        } else {
          hooks.vlog("metric-skew", String(d));
        }
      }
    }
    if (msg.type === "error")
      hooks.vlog("rt-error", String(msg.error?.message ?? "").slice(0, 60));
    if (msg.type === "conversation.item.input_audio_transcription.completed") {
      // a.30 - rt only emits this once transcription is switched on in the
      // session mint (/api/realtime/token). Before a.30 it never arrived at
      // all, so every word the Owner spoke on this engine was unrecoverable - the
      // exact silent half-loss the a.30 spec warned about for the bridge.
      voiceTurn("user", String(msg.transcript ?? ""));
    }
    if (msg.type === "response.done") {
      responseActive = false;
      if (audioEl) audioEl.muted = false;
      doneCount += 1;
      let transcript = "";
      for (const item of msg.response?.output ?? []) {
        if (item.type === "message")
          for (const c of item.content ?? [])
            if (typeof c.transcript === "string")
              transcript += c.transcript + " ";
      }
      const words = transcript.split(/\s+/).filter(Boolean).length;
      if (words > 0) {
        mWords.push(words);
        hooks.vlog("rt-words", String(words));
      }
      voiceTurn("assistant", transcript);
      if (doneCount % PIN_EVERY === 0) {
        send({
          type: "conversation.item.create",
          item: {
            type: "message",
            role: "system",
            content: [{ type: "input_text", text: PIN_TEXT }],
          },
        });
        hooks.vlog("rt-pin");
      }
      if (queuedCreate) {
        queuedCreate = false;
        mAnswerNext = true;
        send({ type: "response.create" });
      }
      for (const item of msg.response?.output ?? []) {
        if (
          item.type === "function_call" &&
          item.name === "ask_atlas_brain" &&
          item.call_id
        ) {
          void bridgeBrainCall(hooks, item.call_id, item.arguments ?? "{}");
        }
      }
    }
  };
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  const answer = await fetch("https://api.openai.com/v1/realtime/calls", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + String(tok.value),
      "Content-Type": "application/sdp",
    },
    body: offer.sdp,
  }).then((r) =>
    r.ok ? r.text() : Promise.reject(new Error("sdp " + r.status))
  );
  if (!active || !pc) return;
  await pc.setRemoteDescription({ type: "answer", sdp: answer });
  hooks.vlog("rt-connected");
}

async function bridgeBrainCall(hooks: RtHooks, callId: string, rawArgs: string) {
  let message = "";
  try {
    const a = JSON.parse(rawArgs) as { message?: string };
    if (typeof a.message === "string") message = a.message;
  } catch {
    // leave message empty; the brain will ask for a repeat
  }
  mBrainCalls += 1;
  hooks.vlog("rt-brain", message.length + "ch");
  const t0 = performance.now();
  let settled = false;
  let statusSpoken = false;
  hooks.onBusy?.(true);
  const watchdog = window.setInterval(() => {
    if (settled || !dc || dc.readyState !== "open" || responseActive) return;
    if (statusSpoken) return;
    statusSpoken = true;
    mSanctionNext = true;
    send({
      type: "response.create",
      response: {
        conversation: "none",
        instructions:
          "The answer is still being worked out. Say ONE brief, natural, in-character line in your soft Tipperary lilt letting them know you are still on it - no name. You will say this only once: after it, stay silent until the answer arrives; the screen shows them you are working. Nothing else.",
      },
    });
    hooks.vlog("rt-status");
  }, 2500);
  let output = "";
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversationId: hooks.getConversationId(),
        message,
        voice: true,
        stream: false,
        pageContext: hooks.getPageContext?.() ?? "",
      }),
    });
    if (!res.ok) throw new Error("chat " + res.status);
    const data = (await res.json()) as {
      conversationId?: number;
      reply?: { content?: string };
    };
    if (typeof data.conversationId === "number")
      hooks.setConversationId(data.conversationId);
    if (data.reply && typeof data.reply.content === "string")
      output = data.reply.content;
  } catch (err) {
    hooks.vlog("rt-brain-fail", err instanceof Error ? err.message : "?");
    output =
      "I hit a snag reaching my own thoughts there - give me that once more?";
  }
  settled = true;
  window.clearInterval(watchdog);
  hooks.onBusy?.(false);
  hooks.vlog(
    "rt-brain-done",
    Math.round(performance.now() - t0) + "ms " + output.length + "ch"
  );
  if (!dc || dc.readyState !== "open") return;
  send({
    type: "conversation.item.create",
    item: { type: "function_call_output", call_id: callId, output },
  });
  if (responseActive) {
    queuedCreate = true;
  } else {
    mAnswerNext = true;
    send({ type: "response.create" });
  }
}
