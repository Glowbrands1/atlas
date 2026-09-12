"use client";

/**
 * v0.9 alpha.9 - owned-stack bake-off engine (council directive, s21).
 * ElevenLabs Agents over WebSocket: accent and prosody live in the VOICE
 * (Voice Design), not in a prompt - the council's "controllable TTS" seat.
 * Claude stays the conversationalist through the OpenAI-compatible bridge
 * at /api/agents/llm (configured as the agent's Custom LLM).
 * Flag-gated and OFF by default: ?el=1 sets sticky opt-in ("atlas-el"),
 * ?el=0 clears it. Realtime remains the daily driver until this track
 * wins on the Owner's ears. Degrades cleanly: no env, no agent - voice-on fails
 * fast and the caller falls back like any rt-fail.
 * Audio: PCM16 mono - 24 kHz down from the agent, 16 kHz up from the mic.
 * POST /api/agents/setup {op:"apply"} writes the matching formats onto the
 * agent; the two sides must always be changed together.
 * Metrics mirror the FRIDAY spec: el-ttfa (user_transcript -> first
 * audio), el-words per reply, el-metrics summary on stop.
 */

import type { RtHooks } from "./realtime";
import {
  pctile,
  postSessionMetrics,
  voiceSessionStart,
  voiceSessionEnd,
  voiceExternalId,
  voiceTurn,
} from "./realtime";

let ws: WebSocket | null = null;
let mic: MediaStream | null = null;
let capCtx: AudioContext | null = null;
let capSrc: MediaStreamAudioSourceNode | null = null;
let capProc: ScriptProcessorNode | null = null;
let capGain: GainNode | null = null;
let playCtx: AudioContext | null = null;
let playT = 0;
let liveSources: AudioBufferSourceNode[] = [];
let active = false;
let curHooks: RtHooks | null = null;

/**
 * a.22 - dead-line watchdog.
 *
 * The a.18 failover only fires when the socket CLOSES. On 8/18 the Owner got the
 * greeting and then silence with the socket still open and healthy: from their
 * chair the line was dead, but nothing in the client disagreed, so nothing
 * failed over. Silence is a state now, not an absence.
 *
 *  - They have been talking for a while and no user_transcript has ever come
 *    back  ->  she cannot hear them.
 *  - A turn was accepted (transcript or response) and no audio followed
 *    ->  she cannot speak back.
 *
 * Either one hands the conversation to the built-in engine instead of
 * leaving them talking to a socket that is technically fine.
 */
/**
 * a.28 - THE DEAF WATCHDOG NO LONGER HANGS UP. It observes and logs.
 *
 * It was written in a.22 for a real-sounding fear and it never once caught
 * a real fault. It fired twice in production and both times ElevenLabs had
 * the call transcribed word for word:
 *
 * - 8/17 22:10, 12.7s in, on "Uh, just checking in, how are you doing
 * in-house, the systems of the project?"
 * - 8/18 04:02, 55.8s in, in the middle of "Frank, you are blunt. Let us
 * enhance the friendly factor by ten percent all the way around."
 *
 * THE CAUSE was never the timeout. It was that the agent had no client
 * event that arrives while the Owner is speaking, so between her last word and
 * their committed transcript the wire carried ping and nothing else - and
 * ping was excluded from the liveness clock on purpose. "No non-ping
 * inbound for N seconds" was therefore not a second condition at all. It
 * was "no transcript for N seconds" in a different coat, and it is
 * structurally true of every turn longer than N.
 *
 * a.27 fixed that at the source: vad_score is on at the agent now. It is a
 * real heartbeat and it was measured, not assumed - a 111-second replay
 * against the live agent on 2026-08-18 streaming 38 seconds of synthesised
 * speech produced 113 vad_score frames, about one a second, 1.00 while the
 * speech ran and 0.00 through the silences, and ElevenLabs returned the
 * whole 732-character utterance word perfect. Replayed against that event
 * stream, the a.26 rule does not fire. tentative_user_transcript is
 * requested too but was never delivered in that run; vad_score carries it.
 *
 * (An earlier probe suggested vad_score stopped after five seconds. That
 * was the test lying, not the API: the probe ran in a hidden tab and Chrome
 * had throttled its sender to roughly one tick a second, so ElevenLabs was
 * being fed a tenth of real time. Anything measured from a background tab
 * has to be paced off a clock the browser cannot throttle.)
 *
 * So why is the hang-up still gone? Because the branch is 0 for 2 in the
 * only trials it has ever had, both of them expensive, and it has no
 * confirmed true positive to weigh against that. It now has a signal it can
 * act on honestly, and el-quiet is it serving its notice: one line per call,
 * with the vad state attached. When el-quiet has ridden along through a week
 * of real calls without appearing, restoring the hang-up is a one-line
 * change and an informed decision instead of another guess.
 *
 * What still hangs up:
 * - mute-no-audio, which asks a question that CAN be answered: a turn was
 * accepted and no audio ever came back for it.
 * - the a.18 failover on socket close, for a line that genuinely drops.
 */
const HEARD_TIMEOUT_MS = 30000;
/** A pause this long ends the current utterance for the quiet timer. */
const SPEECH_GAP_MS = 1500;
const REPLY_TIMEOUT_MS = 12000;
/** performance.now() of the last frame received from the agent, of any kind. */
let lastInboundAt = 0;
/**
 * a.27 - performance.now() of the last frame that could only have come out
 * of the ASR pipeline. She can talk while deaf, so audio and agent_response
 * are not proof she can hear; vad_score and the transcripts are.
 */
let lastHeardAt = 0;
/** True once a vad_score has arrived. Recorded in el-quiet; acted on nowhere. */
let vadSeen = false;
/** One el-quiet line per call, not one every two seconds. */
let quietLogged = false;
/** Why the watchdog last killed a call - drives a short demotion, not a long one. */
let lastDead = "";

let lastSpeechAt = 0;
let speechSince = 0;
let awaitingAudioSince = 0;
/**
 * a.30 - PAUSE. While paused the mic uplink and the playback are
 * suppressed and the socket stays open, so resume is instant. After
 * HOLD_MS the socket is dropped and the call goes cold, to be rebuilt on
 * resume with a recap. ElevenLabs bills per CONNECTED minute and the Owner has
 * roughly 200-275 of them a month, so a two-minute hold costs about 1% of
 * a month; a ten-minute hold would cost five times that, which is not a
 * reasonable price for a pause.
 */
let paused = false;
/** Set while WE close the socket on purpose, so onclose does not fail over. */
let goingCold = false;
/**
 * a.32 - audio that arrived while held. a.30 dropped it, and that destroyed
 * any reply in flight when the Owner tapped pause: she believed she had said it,
 * they never heard a word of it, and the resumed call sat silent waiting for
 * a turn that had already happened. Evidence, 2026-08-18: pause at t=91098,
 * el-words 56 at t=92070, then 22.6s of nothing after resume.
 * The a.30 fear was real, so this is bounded and binned on go-cold: a reply
 * must never surface minutes later out of nowhere.
 */
let heldAudio: string[] = [];
let heldSamples = 0;
/**
 * a.32 - keep at most the first ~15s of a held reply. Its opening is what
 * makes it intelligible, so a longer reply loses its tail, not its head.
 */
const HELD_MAX_SECONDS = 15;
/** Recap to hand back on the next socket, set by a cold resume. */
let pendingContext = "";
let watchTimer: ReturnType<typeof setInterval> | null = null;

/**
 * The reason the watchdog last declared the line dead, or "" if the last EL
 * session ended some other way. The dock reads this to decide how long to
 * stand ElevenLabs down for: a watchdog trip is a suspicion, an out-of-credit
 * 402 is a fact, and they should not carry the same sentence.
 */
export function lastElDead(): string {
  return lastDead;
}

function stopWatchdog(): void {
  if (watchTimer) clearInterval(watchTimer);
  watchTimer = null;
  lastSpeechAt = 0;
  speechSince = 0;
  awaitingAudioSince = 0;
  lastInboundAt = 0;
  lastHeardAt = 0;
  vadSeen = false;
  quietLogged = false;
  lastDead = "";
}

function startWatchdog(hooks: RtHooks): void {
  stopWatchdog();
  // Start both clocks now: an agent that never says a single word is the
  // one case where no inbound frame ever arrives to reset them.
  lastInboundAt = performance.now();
  lastHeardAt = lastInboundAt;
  watchTimer = setInterval(() => {
    if (!active || !ws || ws.readyState !== WebSocket.OPEN) return;
    // a.30 - the whole tick is gated on !paused. A paused call in a noisy
    // room would otherwise trip el-quiet, and a pause mid-reply would trip
    // mute-no-audio, hang up and demote ElevenLabs - the exact failure a.28
    // spent a session removing from the other branch.
    if (paused) return;
    const now = performance.now();
    // Quiet: logged, never acted on. a.28 took the hang-up away from this
    // branch because there is no signal on this protocol that separates
    // "she has gone deaf" from "they are talking and she is listening" - see
    // the note above the constants. One line per call, so a genuinely dead
    // line still leaves a fingerprint in the voice log for someone to read.
    if (
      !quietLogged &&
      speechSince &&
      now - speechSince > HEARD_TIMEOUT_MS &&
      now - lastSpeechAt < 3000 &&
      now - lastHeardAt > HEARD_TIMEOUT_MS
    ) {
      quietLogged = true;
      hooks.vlog(
        "el-quiet",
        "spoke=" +
          Math.round(now - speechSince) +
          "ms unheard=" +
          Math.round(now - lastHeardAt) +
          "ms idle=" +
          Math.round(now - lastInboundAt) +
          "ms vad=" +
          (vadSeen ? "seen" : "never")
      );
    }
    // Mute: a turn was accepted and no audio ever arrived for it.
    if (awaitingAudioSince && now - awaitingAudioSince > REPLY_TIMEOUT_MS) {
      declareDead(hooks, "mute-no-audio");
    }
  }, 2000);
}

function declareDead(hooks: RtHooks, reason: string): void {
  stopWatchdog();
  lastDead = reason;
  hooks.vlog("el-dead", reason);
  // onState("closed") is what the dock listens on to fail over; the socket
  // is deliberately closed first so nothing keeps streaming into a corpse.
  try {
    ws?.close();
  } catch {
    // already gone
  }
  if (active) hooks.onState("closed");
}

let eEotAt = 0;
let eTtfas: number[] = [];
let eWords: number[] = [];

function resetMetrics() {
  eEotAt = 0;
  eTtfas = [];
  eWords = [];
}

function emitMetrics(hooks: RtHooks | null) {
  if (!hooks) return;
  if (!eTtfas.length && !eWords.length) return;
  const brief = eWords.filter((w) => w <= 10).length;
  const brevity = eWords.length
    ? Math.round((100 * brief) / eWords.length)
    : 0;
  hooks.vlog(
    "el-metrics",
    "ttfa p50:" +
      pctile(eTtfas, 50) +
      "ms p95:" +
      pctile(eTtfas, 95) +
      "ms brevity:" +
      brevity +
      "% (" +
      eWords.length +
      " turns)"
  );
  // a.19: same durable summary as rt, so the two engines are compared on
  // identical measures rather than on whichever log survived.
  postSessionMetrics({
    engine: "el",
    turns: eWords.length,
    ttfaP50: pctile(eTtfas, 50),
    ttfaP95: pctile(eTtfas, 95),
    brevity,
    // a.21: every ElevenLabs turn is routed through the Claude brain by the
    // custom-LLM bridge at /api/agents/llm, so brain calls equal replies by
    // construction. Posting nothing left the column at 0 and made the
    // comparison card read as though this engine never consulted the Owner's
    // world - the exact opposite of what it does.
    brainCalls: eWords.length,
  });
}

export function elActive(): boolean {
  return active;
}

/** Local cut for a tap-to-interrupt: stop playback now; server follows. */
export function elInterrupt(): void {
  stopPlayback();
}


/** a.30: true while the call is held or cold, rather than ended. */
export function elIsPaused(): boolean {
  return paused;
}

/** a.30: true when the hold expired and the socket is gone but the call is not. */
export function elCold(): boolean {
  return active && !ws;
}

/**
 * a.30: hold. Clearing awaitingAudioSince is the whole ballgame here -
 * leave it set and the mute watchdog fires twelve seconds into a pause,
 * hangs up, and demotes ElevenLabs. That is the single most likely way to
 * ship a regression in this feature, so it is done first and explicitly.
 */
export function elPause(hooks?: RtHooks): void {
  if (!active || paused) return;
  paused = true;
  awaitingAudioSince = 0;
  // a.32 - this pause gets its own buffer.
  heldAudio = [];
  heldSamples = 0;
  speechSince = 0;
  lastSpeechAt = 0;
  stopPlayback();
  hooks?.vlog("el-pause");
}

/** a.30: back to live on the same socket. All the clocks start clean. */
export function elResume(hooks?: RtHooks): void {
  if (!paused) return;
  paused = false;
  goingCold = false;
  awaitingAudioSince = 0;
  speechSince = 0;
  lastSpeechAt = 0;
  lastInboundAt = performance.now();
  lastHeardAt = lastInboundAt;
  // a.32 - hand back the reply that landed while they were away, in order,
  // before anything new. This is the whole point of the fix.
  const sink = hooks ?? curHooks;
  if (heldAudio.length && sink) {
    sink.vlog("el-held", heldAudio.length + " chunks");
    for (const b of heldAudio) schedule(sink, b);
  }
  heldAudio = [];
  heldSamples = 0;
  hooks?.vlog("el-resume");
}

/**
 * a.30: drop the socket, keep the call. Deliberately NOT stopAgents -
 * that ends the voice conversation and would split one call across two
 * rows. The 900s connection cap counts wall clock, not speech, which is
 * the second argument for a short hold.
 */
export function elGoCold(hooks?: RtHooks): void {
  if (!active) return;
  goingCold = true;
  // a.32 - a held reply is stale once the socket dies; the recap carries
  // the thread instead. Binning here is what keeps the a.30 fear from
  // coming true.
  heldAudio = [];
  heldSamples = 0;
  hooks?.vlog("el-cold", "hold expired");
  teardown();
}

/** a.30: queue the cold-resume recap; sent the moment the socket opens. */
export function elQueueContext(text: string): void {
  pendingContext = text.slice(0, 4000);
}

/** a.15: non-interrupting context note (page changes) into the live convo. */
export function elContext(text: string): void {
  if (!ws || ws.readyState !== WebSocket.OPEN || !text) return;
  try {
    ws.send(JSON.stringify({ type: "contextual_update", text }));
    curHooks?.vlog("el-context", text.length + "ch");
  } catch {
    // context is best-effort
  }
}

/**
 * a.20: the agent speaks at 24 kHz now (Creator tier). This MUST stay equal
 * to conversation_config.tts.agent_output_audio_format on the ElevenLabs
 * side - decoding 24 kHz samples at 16 kHz plays her back slow and low.
 * The uplink stays 16 kHz on purpose: Scribe is trained there, so more
 * bandwidth up buys nothing but cellular data.
 */
const EL_OUT_RATE = 24000;

/** Timed demotion set by the a.18 failover (see demoteEl). */
const DEMOTE_KEY = "atlas-el-until";

/**
 * a.20: a dead EL session used to write atlas-el="0" and strand the device on
 * rt forever - a transient outage silently became a permanent decision, which
 * is most of what went wrong on 8/17. Demotion is a timed lease now.
 */
export function demoteEl(minutes = 30): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      DEMOTE_KEY,
      String(Date.now() + minutes * 60000)
    );
  } catch {
    // private mode: the demotion lasts only as long as the tab does
  }
}

/**
 * The engine this device should use right now. Pure - no side effects, so
 * Settings and the dock can both ask without fighting each other.
 * Precedence, highest first: a live demotion > the Owner's Settings pick >
 * NEXT_PUBLIC_VOICE_ENGINE > ElevenLabs.
 */
export function engineNow(): "el" | "rt" {
  if (typeof window === "undefined") return "rt";
  try {
    const until = Number(window.localStorage.getItem(DEMOTE_KEY) ?? 0);
    if (until > Date.now()) return "rt";
    if (until) window.localStorage.removeItem(DEMOTE_KEY);
    const flag = window.localStorage.getItem("atlas-el");
    if (flag === "1") return "el";
    if (flag === "0") return "rt";
    return process.env.NEXT_PUBLIC_VOICE_ENGINE === "rt" ? "rt" : "el";
  } catch {
    return "rt";
  }
}

/**
 * a.20: ElevenLabs is the default engine now instead of a ?el=1 opt-in. The
 * URL flag could never reach the installed iPhone PWA, which is exactly what
 * blocked promoting EL everywhere; the flag still works as a one-off override.
 */
export function elEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const q = new URLSearchParams(window.location.search).get("el");
    if (q === "1") {
      window.localStorage.setItem("atlas-el", "1");
      window.localStorage.removeItem(DEMOTE_KEY);
    }
    if (q === "0") window.localStorage.setItem("atlas-el", "0");
  } catch {
    // private mode: fall through to whatever engineNow can work out
  }
  return engineNow() === "el";
}

/** Exported for test only (a.69): the uplink encoder. */
export function b64FromInt16(i16: Int16Array): string {
  const bytes = new Uint8Array(i16.buffer, i16.byteOffset, i16.byteLength);
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** Exported for test only (a.69): the downlink decoder. */
export function int16FromB64(b64: string): Int16Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Int16Array(bytes.buffer);
}

/**
 * a.23 - proper anti-aliasing before decimation.
 *
 * The old decimator averaged three samples and called it a downsample. That
 * is a box filter, and a bad one: everything above 8 kHz - sibilance,
 * fricatives, the parts of speech that tell "calendar" apart from "toilet" -
 * folded back into the band as noise instead of being removed. It survived
 * the transcriber ElevenLabs used to run. It did not survive Scribe v2,
 * which is what the agent was quietly migrated onto, and the evidence is in
 * their own transcript for 8/18: "what is on my calendar for tomorrow" came
 * through as "where is the toilet for more".
 *
 * Two cascaded Butterworth sections at 7 kHz, state carried across blocks so
 * there is no discontinuity at every buffer boundary, then take every Nth
 * sample. Mic uplink stays 16 kHz - Scribe is trained there; the problem was
 * never the rate, it was what we did on the way down to it.
 */
interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

function makeBiquad(fs: number, fc: number, q: number): Biquad {
  const w0 = (2 * Math.PI * fc) / fs;
  const cw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 - cw) / 2 / a0,
    b1: (1 - cw) / a0,
    b2: (1 - cw) / 2 / a0,
    a1: (-2 * cw) / a0,
    a2: (1 - alpha) / a0,
    x1: 0,
    x2: 0,
    y1: 0,
    y2: 0,
  };
}

function stepBiquad(f: Biquad, x: number): number {
  const y = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
  f.x2 = f.x1;
  f.x1 = x;
  f.y2 = f.y1;
  f.y1 = y;
  return y;
}

/** Rebuilt per capture session; cleared in teardown so state never leaks. */
let antiAlias: Biquad[] = [];

/**
 * Downsample mic float samples to 16 kHz PCM16, anti-aliased.
 * Exported since a.69: this is the function the "toilet for more" transcript
 * was traced to, and it had no test.
 */
export function downTo16k(f32: Float32Array, fromRate: number): Int16Array {
  if (!antiAlias.length)
    antiAlias = [
      // Butterworth 4th order = two sections at these Q values.
      makeBiquad(fromRate, 7000, 0.5412),
      makeBiquad(fromRate, 7000, 1.3066),
    ];
  const ratio = fromRate / 16000;
  const outLen = Math.floor(f32.length / ratio);
  const filtered = new Float32Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    let v = f32[i];
    for (const b of antiAlias) v = stepBiquad(b, v);
    filtered[i] = v;
  }
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const idx = Math.min(f32.length - 1, Math.round(i * ratio));
    const c = Math.max(-1, Math.min(1, filtered[idx]));
    out[i] = c < 0 ? c * 0x8000 : c * 0x7fff;
  }
  return out;
}

function stopPlayback() {
  for (const s of liveSources) {
    try {
      s.stop();
    } catch {
      // already stopped
    }
  }
  liveSources = [];
  playT = 0;
  curHooks?.onSpeaking?.(false);
}

function teardown() {
  stopWatchdog();
  antiAlias = [];
  stopPlayback();
  if (capProc) capProc.onaudioprocess = null;
  try {
    capSrc?.disconnect();
    capProc?.disconnect();
    capGain?.disconnect();
  } catch {
    // already disconnected
  }
  capSrc = null;
  capProc = null;
  capGain = null;
  capCtx?.close().catch(() => {});
  capCtx = null;
  playCtx?.close().catch(() => {});
  playCtx = null;
  try {
    ws?.close();
  } catch {
    // already closed
  }
  ws = null;
  if (mic) for (const t of mic.getTracks()) t.stop();
  mic = null;
}

export function stopAgents(hooks?: RtHooks): void {
  const wasActive = active;
  active = false;
  paused = false;
  goingCold = false;
  pendingContext = "";
  heldAudio = [];
  heldSamples = 0;
  emitMetrics(hooks ?? curHooks);
  curHooks = null;
  teardown();
  voiceSessionEnd();
  if (wasActive) hooks?.onState("closed");
}

function schedule(hooks: RtHooks, b64: string) {
  try {
    if (!playCtx || playCtx.state === "closed") playCtx = new AudioContext();
    if (playCtx.state === "suspended") playCtx.resume().catch(() => {});
    hooks.onBusy?.(false);
    const i16 = int16FromB64(b64);
    if (!i16.length) return;
    awaitingAudioSince = 0; // audio arrived - the mute watchdog stands down
    if (!liveSources.length && playT === 0)
      hooks.vlog("el-audio", playCtx.state + " " + i16.length + "s");
    const f32 = new Float32Array(i16.length);
    for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 0x8000;
    const buf = playCtx.createBuffer(1, f32.length, EL_OUT_RATE);
    buf.copyToChannel(f32, 0);
    const src = playCtx.createBufferSource();
    src.buffer = buf;
    src.connect(playCtx.destination);
    // 150ms initial lead absorbs network jitter (60ms crackled); an
    // underrun (playT fell behind the clock) re-arms the lead instead of
    // scheduling into the past.
    const lead = playT === 0 || playT < playCtx.currentTime ? 0.15 : 0;
    const t0 = Math.max(playCtx.currentTime + lead, playT);
    src.start(t0);
    playT = t0 + buf.duration;
    if (!liveSources.length) hooks.onSpeaking?.(true);
    liveSources.push(src);
    src.onended = () => {
      liveSources = liveSources.filter((s) => s !== src);
      if (!liveSources.length) hooks.onSpeaking?.(false);
    };
    if (eEotAt) {
      const d = Math.round(performance.now() - eEotAt);
      eEotAt = 0;
      if (d >= 0 && d <= 60000) {
        eTtfas.push(d);
        hooks.vlog("el-ttfa", d + "ms");
      } else {
        hooks.vlog("metric-skew", String(d));
      }
    }
  } catch (err) {
    hooks.vlog("el-play-fail", err instanceof Error ? err.name : "?");
  }
}

function startCapture(hooks: RtHooks) {
  if (!mic) return;
  try {
    if (!capCtx || capCtx.state === "closed") capCtx = new AudioContext();
    if (capCtx.state === "suspended") capCtx.resume().catch(() => {});
    capSrc = capCtx.createMediaStreamSource(mic);
    capProc = capCtx.createScriptProcessor(4096, 1, 1);
    capGain = capCtx.createGain();
    capGain.gain.value = 0;
    const rate = capCtx.sampleRate;
    capProc.onaudioprocess = (e) => {
      e.outputBuffer.getChannelData(0).fill(0);
      if (paused) {
        // No uplink, no speech tracking, and a still ring. Leaving the RMS
        // block running would keep updating speech state from a room she
        // is not listening to.
        hooks.onLevel?.(0);
        return;
      }
      const f = e.inputBuffer.getChannelData(0);
      // a.22: the watchdog needs to know whether the Owner is actually talking,
      // independently of the ring animation, so it can tell "she cannot hear
      // them" apart from "nobody has said anything yet".
      let energy = 0;
      for (let i = 0; i < f.length; i++) energy += f[i] * f[i];
      const rms = Math.sqrt(energy / f.length);
      if (rms > 0.035 && !liveSources.length) {
        const at = performance.now();
        // a.26: a gap longer than SPEECH_GAP_MS starts a new utterance. Without
        // this, speechSince meant "when they first made a sound in this call" and
        // the deaf timer could expire on a man who had been quiet for a minute.
        if (speechSince && at - lastSpeechAt > SPEECH_GAP_MS) speechSince = 0;
        lastSpeechAt = at;
        if (!speechSince) speechSince = lastSpeechAt;
      }
      if (hooks.onLevel) {
        // a.17: live mic level → the dock ring pulses while ATLAS hears the Owner
        let sum = 0;
        for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
        hooks.onLevel(Math.sqrt(sum / f.length));
      }
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const i16 = downTo16k(f, rate);
      ws.send(JSON.stringify({ user_audio_chunk: b64FromInt16(i16) }));
    };
    capSrc.connect(capProc);
    capProc.connect(capGain);
    capGain.connect(capCtx.destination);
    hooks.vlog("el-capture", rate + "Hz");
  } catch (err) {
    hooks.vlog("el-capture-fail", err instanceof Error ? err.name : "?");
  }
}

interface ElMsg {
  type?: string;
  ping_event?: { event_id?: number };
  audio_event?: { audio_base_64?: string };
  user_transcription_event?: { user_transcript?: string };
  agent_response_event?: { agent_response?: string };
  interruption_event?: { reason?: string };
  conversation_initiation_metadata_event?: {
    agent_output_audio_format?: string;
    user_input_audio_format?: string;
    conversation_id?: string;
  };
}

export async function startAgents(hooks: RtHooks): Promise<void> {
  teardown(); // never two sessions
  active = true;
  curHooks = hooks;
  paused = false;
  goingCold = false;
  resetMetrics();
  voiceSessionStart("el");
  hooks.onState("connecting");
  // Autoplay policy: BOTH AudioContexts must be born inside the orb tap
  // (this synchronous call frame), or Chrome suspends them silently -
  // no mic frames in, no sound out (first live test, s21).
  playCtx = new AudioContext();
  playCtx.resume().catch(() => {});
  capCtx = new AudioContext();
  capCtx.resume().catch(() => {});
  hooks.vlog("el-ctx", playCtx.state + "/" + capCtx.state);
  const [tok, micStream] = await Promise.all([
    fetch("/api/agents/token", { method: "POST" }).then((r) =>
      r.ok
        ? (r.json() as Promise<{ url?: string }>)
        : Promise.reject(new Error("el-token " + r.status))
    ),
    navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    }),
  ]);
  mic = micStream;
  if (!active) {
    teardown();
    return;
  }
  const url = String(tok.url ?? "");
  if (!url) throw new Error("el-no-signed-url");
  hooks.vlog("el-token");
  ws = new WebSocket(url);
  ws.onopen = () => {
    hooks.vlog("el-open");
    hooks.onState("live");
    ws?.send(JSON.stringify({ type: "conversation_initiation_client_data" }));
    const ctx = hooks.getPageContext?.();
    if (ctx)
      ws?.send(JSON.stringify({ type: "contextual_update", text: ctx }));
    // a.30 - a cold resume queued the thread before this socket existed.
    // Hand it back now, non-interrupting, so she picks up mid-conversation
    // instead of greeting a stranger she was talking to two minutes ago.
    if (pendingContext) {
      ws?.send(
        JSON.stringify({ type: "contextual_update", text: pendingContext })
      );
      pendingContext = "";
      hooks.vlog("el-recap");
    }
    startCapture(hooks);
    startWatchdog(hooks);
  };
  ws.onclose = (ev) => {
    // a.22: the close code is the single most useful fact about a call that
    // ended on its own, and it used to be thrown away. 1000 is a clean end;
    // 1002/1008 is ElevenLabs refusing us; 1006 is the network.
    stopWatchdog();
    hooks.vlog(
      "el-close",
      String(ev.code) + (ev.reason ? " " + ev.reason.slice(0, 80) : "")
    );
    // a.30 - a cold pause closes this on purpose. Reading that as a dropped
    // line would fail the call over to rt while the Owner is only paused.
    if (active && !goingCold) hooks.onState("closed");
  };
  ws.onerror = () => {
    hooks.vlog("el-ws-error");
  };
  ws.onmessage = (e) => {
    let msg: ElMsg;
    try {
      msg = JSON.parse(e.data as string) as ElMsg;
    } catch {
      return;
      }
      // a.26: ANY inbound frame except the keepalive is proof the far end is
      // alive. a.27: that is not the same as proof she can still HEAR them.
      // audio and agent_response prove only that she is still talking, and a
      // deaf agent can still talk. lastHeardAt tracks the frames that can
      // only come out of the ASR pipeline - vad_score above all, which
      // streams whether or not anyone is speaking and is the heartbeat the
      // deaf branch now watches. ping stays excluded from both: a socket can
      // pong perfectly while the service behind it has stopped listening.
      const nowIn = performance.now();
      if (msg.type !== "ping") lastInboundAt = nowIn;
      if (
        msg.type === "vad_score" ||
        msg.type === "tentative_user_transcript" ||
        msg.type === "user_transcript" ||
        msg.type === "interruption" ||
        msg.type === "asr_initiation_metadata"
      )
        lastHeardAt = nowIn;
      if (msg.type === "vad_score") {
        // The first one earns a line in the log - it is the proof the
        // heartbeat is switched on at the agent. The rest are silent: they
        // arrive several times a second and one entry each would drown
        // every other event in the call.
        if (!vadSeen) {
          vadSeen = true;
          hooks.vlog("el-vad", "heartbeat on");
        }
        return;
      }
      if (msg.type === "tentative_user_transcript") {
        // She is part way through hearing them. Nothing to show yet, but the
        // deaf timer has no business running while these are arriving.
        speechSince = 0;
        return;
      }
      if (msg.type === "ping") {
        ws?.send(
          JSON.stringify({ type: "pong", event_id: msg.ping_event?.event_id })
        );
      }
    if (msg.type === "conversation_initiation_metadata") {
      const m = msg.conversation_initiation_metadata_event;
      hooks.vlog(
        "el-connected",
        String(m?.agent_output_audio_format ?? "?") +
          " " +
          String(m?.user_input_audio_format ?? "?")
      );
      // a.30 - the id ElevenLabs files this call under. It is the pointer
      // back to their record of it: audio, per-turn timings, termination
      // reason. Stored on the conversation row, never duplicated here.
      if (m?.conversation_id) voiceExternalId(String(m.conversation_id));
      // a.22: with the handshake event finally switched on in the agent
      // config, this is the one moment the two halves of the audio contract
      // can be checked against each other at runtime instead of by grep.
      const theirs = Number(
        String(m?.agent_output_audio_format ?? "").replace(/[^0-9]/g, "")
      );
      if (theirs && theirs !== EL_OUT_RATE)
        hooks.vlog("el-rate-mismatch", theirs + " vs " + EL_OUT_RATE);
    }
    if (msg.type === "audio") {
      // a.32 - hold inbound audio while paused instead of dropping it.
      // Dropping destroyed any reply that was in flight at the tap.
      const b = msg.audio_event?.audio_base_64;
      if (typeof b !== "string" || !b) return;
      if (paused) {
        // goingCold means this socket is about to die and the reply is
        // genuinely stale - bin it and let the recap carry the thread.
        if (goingCold) return;
        if (heldSamples < EL_OUT_RATE * HELD_MAX_SECONDS) {
          heldAudio.push(b);
          heldSamples += int16FromB64(b).length;
        }
        return;
      }
      schedule(hooks, b);
    }
    if (msg.type === "user_transcript") {
      // She heard them: the deaf timer resets and the mute timer starts.
      speechSince = 0;
      awaitingAudioSince = performance.now();
      eEotAt = performance.now();
      hooks.onBusy?.(true); // orb pulses while the reply is being made
      const t = String(msg.user_transcription_event?.user_transcript ?? "");
      hooks.vlog("el-heard", t.length + "ch");
      voiceTurn("user", t);
    }
    if (msg.type === "agent_response") {
      const t = String(msg.agent_response_event?.agent_response ?? "");
      const words = t.split(/\s+/).filter(Boolean).length;
      // A reply exists in text; audio for it is now overdue until it lands.
      if (words > 0 && !awaitingAudioSince) awaitingAudioSince = performance.now();
      if (words > 0) {
        eWords.push(words);
        hooks.vlog("el-words", String(words));
      }
      voiceTurn("assistant", t);
    }
    if (msg.type === "interruption") {
        stopPlayback();
        // a.26: she cut herself off because she heard them. Proof of life.
        speechSince = 0;
      hooks.vlog("el-mute");
    }
  };
}
