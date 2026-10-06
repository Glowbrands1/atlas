"use client";

// ── VoiceDock: ATLAS's global voice presence ──────────────────────────
// The orb lives in a corner of EVERY hub page (mounted in Shell), so
// the Owner can summon ATLAS's voice no matter which tab they are working in.
// Tap = voice on. While live: tap = barge-in / finish turn; × = end.
// All three engines ride along: OpenAI realtime (default), ElevenLabs
// (?el=1 bake-off track), and the legacy pipeline as final fallback.
// Moved verbatim from the chat page in a.14 — the machinery is the
// s13-s21 battle-tested loop, only the mount point changed.

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { cn, sendJSON } from "@/components/ui";
import {
  onVoiceTurn,
  prefetchRealtimeToken,
  rtActive,
  rtEnabled,
  rtCold,
  rtGoCold,
  rtPause,
  rtQueueContext,
  rtResume,
  startRealtime,
  stopRealtime,
  voiceRecap,
} from "@/lib/realtime";
import {
  demoteEl,
  elActive,
  elContext,
  elEnabled,
  elInterrupt,
  elCold,
  elGoCold,
  elPause,
  elQueueContext,
  elResume,
  lastElDead,
  startAgents,
  stopAgents,
} from "@/lib/agents";
import { isHangUpPhrase } from "@/lib/hangup";
import { pageLabelFor } from "@/lib/nav";
import { APP_VERSION, VOICE_BUILD } from "@/lib/version";
import { elMinutes } from "@/lib/voicecost";
import {
  minutesBand,
  minutesWarning,
  pillText,
  shouldSpeakWarning,
} from "@/lib/voicestatus";

/** Real (silent) audio src: unlocks the <audio> fallback inside a tap (iOS). */
const SILENT_WAV =
  "data:audio/wav;base64,UklGRsQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

interface StreamEvent {
  delta?: string;
  done?: {
    conversationId: number;
    reply: { content: string; provider?: string };
  };
  error?: string;
}

// Module-scope flag so other components (auto-update, chat page) can ask
// whether voice is live without threading React state across the tree.
/**
 * a.30 - how long a paused call keeps its connection before going cold.
 * ElevenLabs bills per connected minute; two minutes is about 1% of the Owner's
 * monthly budget, ten would be five times that. Resume is instant inside
 * the window and rebuilds with a recap outside it, and the Owner is not told
 * which happened - that is the whole point of hybrid.
 */
const HOLD_MS = 120_000;

let voiceOn = false;
export function voiceActive(): boolean {
  return voiceOn;
}

export default function VoiceDock() {
  const [voiceMode, setVoiceMode] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [rtBusy, setRtBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [busy, setBusy] = useState(false);

  const pathname = usePathname();
  const pathRef = useRef(pathname);
  useEffect(() => {
    pathRef.current = pathname;
    // Live context follows the Owner between tabs mid-conversation (EL channel;
    // rt gets it per brain call via getPageContext).
    if (voiceModeRef.current && elActive()) elContext(pageContext());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  // The page name comes from nav.ts, not from a map kept here: the literal
  // one this file used to carry went stale twice, and a page missing from it
  // was read to the model as a raw URL path.
  function pageContext(): string {
    const label = pageLabelFor(pathRef.current || "/");
    return `the Owner is currently looking at the ${label} page of the hub.`;
  }

  const voiceModeRef = useRef(false);
  const conversationIdRef = useRef<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const playingRef = useRef<AudioBufferSourceNode | null>(null);
  const fillerRef = useRef<{
    bufs: AudioBuffer[];
    src: AudioBufferSourceNode | null;
    timer: ReturnType<typeof setTimeout> | null;
  }>({ bufs: [], src: null, timer: null });
  const streamAbortRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const transcribingRef = useRef(false);
  const micPendingRef = useRef(false);
  const micFailsRef = useRef(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const masterGainRef = useRef<GainNode | null>(null);
  const mediaDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const streamElRef = useRef<HTMLAudioElement | null>(null);
  const speechQRef = useRef<{
    seq: number;
    texts: string[];
    open: boolean;
    running: boolean;
  }>({ seq: 0, texts: [], open: false, running: false });
  const silenceRef = useRef<{
    ctx: AudioContext;
    src: MediaStreamAudioSourceNode;
    proc: ScriptProcessorNode;
    gain: GainNode;
    own: boolean;
  } | null>(null);
  const orbRef = useRef<HTMLButtonElement>(null);
  // The ring is written to DIRECTLY, at audio-frame rate. It used to be a
  // --level custom property on orbRef (the parent button) that .voice-ring
  // scaled from - and a custom property inherits, so every one of those
  // writes invalidated style for the whole subtree, dozens of times a
  // second, for the length of a call. Never drive a child's transform from
  // a variable on its parent.
  const ringRef = useRef<HTMLDivElement>(null);
  const [hearing, setHearing] = useState(false);
  const hearingRef = useRef(false);
  const lastLoudRef = useRef(0);
  const speakingRef = useRef(false);
  const wakeRef = useRef<{ release(): Promise<void> } | null>(null);
  const vT0Ref = useRef(0);
  // a.18: which engine is actually carrying the conversation, plus a single
  // line for the Owner when ATLAS had to change engines mid-flight.
  const engineRef = useRef<"el" | "rt" | null>(null);
  const failingOverRef = useRef(false);
  const [engineNote, setEngineNote] = useState<string | null>(null);
  const [engineLive, setEngineLive] = useState<"el" | "rt" | null>(null);
  // a.86: the pill says "Backup voice" after a mid-call engine change
  // instead of leaving the Owner to notice the accent moved.
  const [failedOver, setFailedOver] = useState(false);
  // a.86: ElevenLabs minutes left, read from /api/agents/token at call start
  // and once a minute after. null = unknown or not on ElevenLabs. Auto Top
  // Up is OFF on that account; at zero she goes silent, not over budget.
  const [elMinutesLeft, setElMinutesLeft] = useState<number | null>(null);
  const warnedRef = useRef(false);
  const [diagnostics, setDiagnostics] = useState(false);
  // a.30 - pause. A separate control from the orb, always: ending a call by
  // accident is precisely the frustration this feature exists to remove.
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const coldRef = useRef(false);
  const holdRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function vlog(stage: string, detail = "") {
    const t = vT0Ref.current
      ? Math.round(performance.now() - vT0Ref.current)
      : 0;
    try {
      fetch("/api/voicelog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ t, stage, detail }),
        keepalive: true,
      }).catch(() => {});
    } catch {
      // logging must never break the voice loop
    }
  }

  function ensureAudioCtx(): AudioContext {
    let ctx = audioCtxRef.current;
    if (!ctx || ctx.state === "closed") {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      ctx = new Ctor();
      audioCtxRef.current = ctx;
    }
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  }

  function audioSink(): AudioNode {
    // Playback routes through a MediaStream into an <audio> element: iOS
    // treats element playback as media (like a music app), so ATLAS stays
    // audible with the ringer switch off.
    const ctx = ensureAudioCtx();
    if (!masterGainRef.current || !mediaDestRef.current) {
      try {
        const dest = ctx.createMediaStreamDestination();
        const gain = ctx.createGain();
        gain.gain.value = 1;
        gain.connect(dest);
        masterGainRef.current = gain;
        mediaDestRef.current = dest;
        const el = streamElRef.current ?? new Audio();
        el.setAttribute("playsinline", "true");
        el.autoplay = false;
        el.srcObject = dest.stream;
        el.onpause = () => {
          if (voiceModeRef.current) el.play().catch(() => {});
        };
        streamElRef.current = el;
      } catch (err) {
        vlog("sink-fail", err instanceof Error ? err.name : "?");
        return ctx.destination;
      }
    }
    return masterGainRef.current ?? ctx.destination;
  }

  function stopPlayback() {
    cancelFiller();
    const q = speechQRef.current;
    q.seq += 1;
    q.texts = [];
    q.open = false;
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    try {
      playingRef.current?.stop();
    } catch {
      // already stopped
    }
    playingRef.current = null;
    const a = audioRef.current;
    if (a) {
      a.pause();
      a.removeAttribute("src");
    }
  }

  useEffect(() => {
    // s19: pre-mint the realtime token so voice-on connects instantly.
    if (rtEnabled() && !elEnabled()) prefetchRealtimeToken();
  }, []);

  /**
   * Hooks shared by both realtime engines. Built by a function (a.18) so a
   * failover can bring the other engine up without rebuilding this by hand.
   */
  function buildHooks() {
    return {
      vlog,
      getConversationId: () => conversationIdRef.current,
      setConversationId: (id: number) => {
        conversationIdRef.current = id;
      },
      onState: (s: "connecting" | "live" | "closed") => {
        vlog("rt-state", s);
        // ElevenLabs ends the call itself when its quota is gone. The orb
        // stayed lit and silent, which reads exactly like "she didn't
        // notice I finished" - so an EL session that dies while voice is
        // still on hands the conversation to rt rather than going quiet.
        if (s === "closed" && voiceModeRef.current && engineRef.current === "el")
          failoverToRt("el-closed");
      },
      onBusy: (b: boolean) => setRtBusy(b),
      onSpeaking: (s: boolean) => {
        speakingRef.current = s;
        setSpeaking(s);
      },
      getPageContext: () => pageContext(),
      onLevel: (rms: number) => {
        // a.17 (the Owner's ask): the ring pulses while ATLAS hears them. Loud
        // frames latch it on; quiet decays it off. Her own speech never
        // lights it (speakingRef gate).
        if (ringRef.current)
          ringRef.current.style.transform = `scale(${
            1.06 + Math.min(rms * 2.5, 0.35) * 2.2
          })`;
        const now = performance.now();
        if (rms > 0.03 && !speakingRef.current) {
          lastLoudRef.current = now;
          if (!hearingRef.current) {
            hearingRef.current = true;
            setHearing(true);
          }
        } else if (hearingRef.current && now - lastLoudRef.current > 450) {
          hearingRef.current = false;
          setHearing(false);
        }
      },
    };
  }

  /**
   * a.18: EL -> rt failover. ElevenLabs' free tier ran dry on 8/17 and the
   * symptom was silence rather than an error - greeting played, call killed
   * mid-turn, orb still lit. Instead of leaving the Owner talking to a dead
   * socket: demote EL for half an hour, say so once, and bring rt up in the
   * same breath.
   */
  function failoverToRt(reason: string) {
    if (engineRef.current !== "el" || failingOverRef.current) return;
    failingOverRef.current = true;
    engineRef.current = "rt";
    setEngineLive("rt");
    setFailedOver(true);
    // a.20: a timed lease, not a life sentence - one bad socket should not
    // cost them the ElevenLabs voice until they notice and re-picks it.
    // a.26: and the length of that lease should match how sure we are. The
    // watchdog is a suspicion - it was wrong on 8/17, on a call ElevenLabs
    // had transcribed perfectly - so it buys five minutes. A refused socket
    // or a 402 is a fact, and keeps the original half hour.
    const suspicion = lastElDead();
    demoteEl(suspicion ? 5 : 30);
    vlog("el-fallback", reason.slice(0, 60));
    setEngineNote(
      /quota|402/i.test(reason)
        ? "ElevenLabs is out of credits - using the built-in voice."
        : suspicion
          ? "ElevenLabs went quiet - built-in voice for five minutes."
          : "ElevenLabs dropped - using the built-in voice."
    );
    stopAgents();
    setRtBusy(false);
    if (!voiceModeRef.current) {
      failingOverRef.current = false;
      return;
    }
    startRealtime(buildHooks())
      .catch((err: unknown) => {
        vlog("rt-fail", err instanceof Error ? err.message : "?");
        stopRealtime();
        voiceOn = false;
        voiceModeRef.current = false;
        setVoiceMode(false);
      })
      .finally(() => {
        failingOverRef.current = false;
      });
  }

  /**
   * a.30 - hold the call. Suppress the uplink and the playback, keep the
   * connection for HOLD_MS, then drop it. The Owner is never told which side of
   * that line they are on; the label says "Paused" either way.
   */
  function pauseVoice() {
    if (!voiceModeRef.current || pausedRef.current) return;
    pausedRef.current = true;
    setPaused(true);
    if (engineRef.current === "el") elPause();
    else rtPause();
    vlog("voice-pause", engineRef.current ?? "?");
    if (holdRef.current) clearTimeout(holdRef.current);
    holdRef.current = setTimeout(() => {
      holdRef.current = null;
      if (!pausedRef.current) return;
      coldRef.current = true;
      if (engineRef.current === "el") elGoCold();
      else rtGoCold();
      vlog("voice-cold", HOLD_MS + "ms");
    }, HOLD_MS);
  }

  /**
   * a.30 - resume. Inside the hold window this is instant. Outside it the
   * connection is rebuilt and she is handed the thread back through a
   * non-interrupting context update, on the SAME voice session id, so both
   * halves of the call land in one conversation row.
   */
  async function resumeVoice() {
    if (!pausedRef.current) return;
    if (holdRef.current) {
      clearTimeout(holdRef.current);
      holdRef.current = null;
    }
    pausedRef.current = false;
    setPaused(false);
    const useEl = engineRef.current === "el";
    const wasCold = coldRef.current || (useEl ? elCold() : rtCold());
    if (!wasCold) {
      if (useEl) elResume();
      else rtResume();
      vlog("voice-resume", "held");
      return;
    }
    coldRef.current = false;
    vlog("voice-resume", "cold rebuild");
    const recap = voiceRecap();
    if (recap) {
      const handback = "Earlier in this same call, before the Owner paused it:\n" + recap;
      if (useEl) elQueueContext(handback);
      else rtQueueContext(handback);
    }
    try {
      await (useEl ? startAgents : startRealtime)(buildHooks());
    } catch (err) {
      vlog("voice-resume-fail", err instanceof Error ? err.message : "?");
      setVoice(false);
    }
  }

  /** a.30: one control, either direction. */
  function togglePause() {
    if (pausedRef.current) void resumeVoice();
    else pauseVoice();
  }

  function setVoice(on: boolean) {
    voiceOn = on;
    voiceModeRef.current = on;
    setVoiceMode(on);
    if (rtEnabled() || elEnabled()) {
      // v0.9: a realtime S2S engine replaces the whole pipeline (mic, VAD,
      // STT, TTS, fillers). Engine pick: ?el=1 = ElevenLabs bake-off track
      // (accent lives in the voice, brain bridged at /api/agents/llm);
      // default = OpenAI realtime.
      const useEl = elEnabled();
      if (on) {
        vT0Ref.current = performance.now();
        vlog(useEl ? "el-mode" : "rt-mode", VOICE_BUILD);
        engineRef.current = useEl ? "el" : "rt";
        setEngineLive(useEl ? "el" : "rt");
        setEngineNote(null);
        setFailedOver(false);
        warnedRef.current = false;
        setElMinutesLeft(null);
        (useEl ? startAgents : startRealtime)(buildHooks()).catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : "?";
          vlog(useEl ? "el-fail" : "rt-fail", msg);
          if (useEl) {
            // Quota gone, key rejected, agent misconfigured - whatever it
            // was, rt can still carry this conversation. Never strand them.
            stopAgents();
            failoverToRt(msg);
            return;
          }
          // Tell them WHY voice didn't start instead of silently switching off.
          const name = (err as { name?: string })?.name || "";
          setEngineNote(
            name === "NotAllowedError" || /permission|denied/i.test(msg)
              ? "Microphone blocked — allow mic access in your browser, then tap the orb again."
              : name === "NotFoundError"
                ? "No microphone found — check your mic, then tap the orb again."
                : "Voice couldn't start. Tap the orb to try again."
          );
          stopRealtime();
          setRtBusy(false);
          voiceOn = false;
          voiceModeRef.current = false;
          setVoiceMode(false);
        });
        navigator.wakeLock
          ?.request("screen")
          .then((s) => {
            wakeRef.current = s;
          })
          .catch(() => {});
      } else {
        // a.30 - a real hang-up clears the pause state and its timer, or a
        // stale hold would fire into a call that no longer exists.
        if (holdRef.current) clearTimeout(holdRef.current);
        holdRef.current = null;
        pausedRef.current = false;
        coldRef.current = false;
        setPaused(false);
        stopAgents();
        stopRealtime();
        setRtBusy(false);
        setSpeaking(false);
        speakingRef.current = false;
        hearingRef.current = false;
        setHearing(false);
        wakeRef.current?.release().catch(() => {});
        wakeRef.current = null;
      }
      return;
    }
    if (on) {
      vT0Ref.current = performance.now();
      micFailsRef.current = 0;
      // Everything audible runs through this AudioContext, created and
      // resumed inside the Owner's tap so iOS treats it as user-initiated.
      const ctx = ensureAudioCtx();
      vlog("voice-on", `${VOICE_BUILD} ctx:${ctx.state}`);
      audioSink();
      const sel = streamElRef.current;
      if (sel && sel.paused)
        sel
          .play()
          .then(() => vlog("sink-media", "ringer-proof"))
          .catch((err: unknown) => {
            vlog("sink-el-fail", err instanceof Error ? err.name : "?");
            try {
              masterGainRef.current?.connect(ensureAudioCtx().destination);
            } catch {
              // already routed
            }
          });
      if (!audioRef.current) audioRef.current = new Audio();
      const a = audioRef.current;
      a.src = SILENT_WAV;
      a.play()
        .then(() => {
          a.pause();
          a.removeAttribute("src");
          vlog("audio-unlocked");
        })
        .catch((err: unknown) =>
          vlog("audio-unlock-fail", err instanceof Error ? err.name : "?")
        );
      primeFillers();
      if (!recorderRef.current && !busyRef.current && !transcribingRef.current)
        startRecording();
      navigator.wakeLock
        ?.request("screen")
        .then((s) => {
          wakeRef.current = s;
        })
        .catch(() => {});
    } else {
      stopPlayback();
      setSpeaking(false);
      streamElRef.current?.pause();
      if (recorderRef.current) stopRecording();
      wakeRef.current?.release().catch(() => {});
      wakeRef.current = null;
    }
  }

  function interruptOrFinish() {
    // Tap the live orb: cut ATLAS off and talk, or finish your turn early.
    micFailsRef.current = 0;
    if (elActive()) {
      // EL engine: tap = instant local cut; the agent hears the barge via VAD.
      vlog("el-barge-tap");
      elInterrupt();
      setSpeaking(false);
      return;
    }
    if (rtActive()) return; // rt barges itself via server VAD, same-tick
    if (speaking || streamAbortRef.current) {
      vlog("barge-in");
      stopPlayback();
      setSpeaking(false);
      if (voiceModeRef.current && !recorderRef.current) startRecording();
      return;
    }
    if (recording) stopRecording();
  }

  function stripForSpeech(md: string): string {
    return md
      .replace(/```[\s\S]*?```/g, " — code on screen — ")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/[*_]{1,3}([^*_]+)[*_]{1,3}/g, "$1")
      .replace(/^\s*[-•]\s+/gm, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 3900);
  }

  function ttsFetch(text: string): Promise<ArrayBuffer> {
    vlog("tts-req", `${text.length}ch`);
    return sendJSON("/api/tts", { text }).then((r) =>
      r.ok
        ? r.arrayBuffer()
        : Promise.reject(new Error(`tts status ${r.status}`))
    );
  }

  async function playViaElement(buf: ArrayBuffer, seq: number): Promise<void> {
    if (seq !== speechQRef.current.seq || !voiceModeRef.current) return;
    const url = URL.createObjectURL(new Blob([buf], { type: "audio/mpeg" }));
    const a = audioRef.current ?? new Audio();
    audioRef.current = a;
    a.src = url;
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(url);
        resolve();
      };
      a.onended = done;
      a.onerror = () => {
        vlog("el-error", String(a.error?.code ?? ""));
        done();
      };
      a.onpause = () => {
        if (a.ended || seq !== speechQRef.current.seq || !voiceModeRef.current)
          done();
      };
      a.play()
        .then(() => vlog("el-playing"))
        .catch((err: unknown) => {
          vlog("el-play-fail", err instanceof Error ? err.name : "?");
          done();
        });
    });
  }

  function pullText(): string | undefined {
    const q = speechQRef.current;
    let t = q.texts.shift();
    if (t === undefined) return undefined;
    while (q.texts.length && t.length + q.texts[0].length < 500) {
      t = t + " " + q.texts.shift();
    }
    return t;
  }

  function fetchChunk(
    text: string
  ): Promise<{ buf: ArrayBuffer; audio: AudioBuffer | null }> {
    return ttsFetch(text).then(async (buf) => {
      try {
        const audio = await ensureAudioCtx().decodeAudioData(buf.slice(0));
        return { buf, audio: audio.length === 0 ? null : audio };
      } catch {
        return { buf, audio: null };
      }
    });
  }

  async function playBuffer(
    chunk: { buf: ArrayBuffer; audio: AudioBuffer | null },
    seq: number
  ): Promise<void> {
    const q = speechQRef.current;
    if (seq !== q.seq || !voiceModeRef.current) return;
    const ctx = ensureAudioCtx();
    if (ctx.state !== "running") {
      vlog("ctx-resume", ctx.state);
      try {
        await ctx.resume();
      } catch {
        // decode/play below will surface the failure
      }
    }
    let audio = chunk.audio;
    if (!audio) {
      try {
        audio = await ctx.decodeAudioData(chunk.buf.slice(0));
        if (audio.length === 0) throw new Error("EmptyDecode");
      } catch (err) {
        vlog(
          "decode-fail",
          chunk.buf.byteLength +
            "b " +
            (err instanceof Error
              ? err.name + ":" + err.message.slice(0, 40)
              : "?")
        );
        await playViaElement(chunk.buf, seq);
        return;
      }
    }
    if (seq !== q.seq || !voiceModeRef.current) return;
    vlog(
      "playing",
      chunk.buf.byteLength + "b " + audio.duration.toFixed(1) + "s ctx:" + ctx.state
    );
    await new Promise<void>((resolve) => {
      const src = ctx.createBufferSource();
      src.buffer = audio;
      src.connect(audioSink());
      playingRef.current = src;
      src.onended = () => {
        if (playingRef.current === src) playingRef.current = null;
        try {
          src.disconnect();
        } catch {
          // already gone
        }
        resolve();
      };
      try {
        src.start();
      } catch {
        resolve();
      }
    });
  }

  async function drainSpeech(seq: number) {
    const q = speechQRef.current;
    if (q.running) return;
    q.running = true;
    setSpeaking(true);
    cancelFiller();
    let prefetch: Promise<{
      buf: ArrayBuffer;
      audio: AudioBuffer | null;
    }> | null = null;
    try {
      for (;;) {
        if (seq !== q.seq || !voiceModeRef.current) return;
        let chunkP = prefetch;
        prefetch = null;
        if (!chunkP) {
          const t = pullText();
          if (t === undefined) {
            if (!q.open) break;
            await new Promise((r) => setTimeout(r, 50));
            continue;
          }
          chunkP = fetchChunk(t);
        }
        const nextText = pullText();
        if (nextText !== undefined) prefetch = fetchChunk(nextText);
        let chunk: { buf: ArrayBuffer; audio: AudioBuffer | null };
        try {
          chunk = await chunkP;
        } catch (err) {
          vlog("tts-fail", err instanceof Error ? err.message : "?");
          continue;
        }
        await playBuffer(chunk, seq);
      }
    } finally {
      q.running = false;
      if (seq === q.seq) {
        setSpeaking(false);
        if (voiceModeRef.current && !recorderRef.current) startRecording();
      } else if (q.texts.length || q.open) {
        void drainSpeech(q.seq);
      }
    }
  }

  function cancelFiller() {
    const f = fillerRef.current;
    if (f.timer !== null) {
      clearTimeout(f.timer);
      f.timer = null;
    }
    try {
      f.src?.stop();
    } catch {
      // already stopped
    }
    f.src = null;
  }

  function primeFillers() {
    const f = fillerRef.current;
    if (f.bufs.length) return;
    const phrases = ["Mm-hm.", "Okay.", "Hmm, let me think.", "Right, one sec."];
    for (const p of phrases) {
      ttsFetch(p)
        .then((buf) => ensureAudioCtx().decodeAudioData(buf.slice(0)))
        .then((audio) => {
          if (audio.length > 0) fillerRef.current.bufs.push(audio);
        })
        .catch(() => {
          // no filler is fine - silence beats a beep
        });
    }
  }

  function earcon() {
    const f = fillerRef.current;
    if (f.timer !== null) clearTimeout(f.timer);
    f.timer = setTimeout(() => {
      f.timer = null;
      const q = speechQRef.current;
      if (!voiceModeRef.current || q.running || playingRef.current) return;
      const buf = f.bufs.length
        ? f.bufs[Math.floor(Math.random() * f.bufs.length)]
        : null;
      if (!buf) return; // cache not ready: stay silent, never beep
      try {
        const ctx = ensureAudioCtx();
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const g = ctx.createGain();
        g.gain.value = 0.9;
        src.connect(g);
        g.connect(audioSink());
        f.src = src;
        src.onended = () => {
          if (fillerRef.current.src === src) fillerRef.current.src = null;
        };
        src.start();
        vlog("filler");
      } catch {
        // a cue must never break the loop
      }
    }, 900);
  }

  function speechBegin(): number {
    const q = speechQRef.current;
    q.seq += 1;
    q.texts = [];
    q.open = true;
    return q.seq;
  }

  function speechEnqueue(text: string, seq: number) {
    const q = speechQRef.current;
    if (seq !== q.seq) return;
    q.texts.push(text);
    void drainSpeech(seq);
  }

  function speechEnd(seq: number) {
    const q = speechQRef.current;
    if (seq === q.seq) q.open = false;
  }

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "visible" && voiceModeRef.current) {
        const ctx = audioCtxRef.current;
        vlog("visible", `ctx:${ctx ? ctx.state : "none"}`);
        if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
        const sel = streamElRef.current;
        if (sel && sel.paused) sel.play().catch(() => {});
        navigator.wakeLock
          ?.request("screen")
          .then((s) => {
            wakeRef.current = s;
          })
          .catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // a.30 - auto-pause when the page is hidden, on touch devices only.
  // iOS suspends a backgrounded PWA mid-call and the AudioContext comes
  // back dead with no error; treating that as a pause makes it recoverable
  // instead of leaving the call to rot. Deliberately NOT done on desktop:
  // alt-tabbing away from a conversation is normal there, and stopping her
  // ears for it would be a regression, not a feature.
  useEffect(() => {
    const touch =
      typeof window !== "undefined" &&
      window.matchMedia("(pointer: coarse)").matches;
    if (!touch) return;
    const onHide = () => {
      if (document.visibilityState === "hidden" && voiceModeRef.current) {
        if (!pausedRef.current) {
          vlog("auto-pause", "hidden");
          pauseVoice();
        }
      }
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Hands-free safety net: if any failure path drops the loop, re-arm the
    // mic within a second instead of waiting for a tap on the orb.
    const id = setInterval(() => {
      if (
        voiceModeRef.current &&
        // a.18: during an EL -> rt handover neither engine is active for a
        // beat. Without this the watchdog would grab the mic for the STT
        // pipeline mid-switch and the Owner would get two ATLASes answering them.
        !failingOverRef.current &&
        !rtActive() &&
        !elActive() &&
        !recorderRef.current &&
        !micPendingRef.current &&
        !transcribingRef.current &&
        !busyRef.current &&
        !speechQRef.current.running &&
        !streamAbortRef.current &&
        micFailsRef.current < 5
      ) {
        vlog("watchdog-rearm");
        startRecording();
      }
    }, 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Auto-update: the installed PWA can serve a stale shell for days. Poll
    // the server version and swap to the new build the moment it is safe.
    // Lives in the dock (a.14) so every tab self-updates, not just Chat.
    let last = 0;
    const check = () => {
      const now = Date.now();
      if (now - last < 60_000) return;
      last = now;
      fetch("/api/status", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!d?.version || d.version === APP_VERSION) return;
          if (voiceModeRef.current || busyRef.current) return;
          if (
            (window as unknown as { __evaChatBusy?: boolean }).__evaChatBusy
          )
            return;
          location.replace(`/?v=${encodeURIComponent(d.version)}`);
        })
        .catch(() => {});
    };
    check();
    const onVis = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Pipeline fallback: record → STT → chat stream → TTS queue ─────
  async function startRecording() {
    if (recorderRef.current || micPendingRef.current) return;
    micPendingRef.current = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : MediaRecorder.isTypeSupported("audio/mp4")
          ? "audio/mp4"
          : "";
      const rec = new MediaRecorder(
        stream,
        mime ? { mimeType: mime } : undefined
      );
      chunksRef.current = [];
      rec.ondataavailable = (e) =>
        e.data.size > 0 && chunksRef.current.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, {
          type: rec.mimeType || "audio/webm",
        });
        if (!voiceModeRef.current) return;
        vlog("rec-stop", `${blob.size}b`);
        if (blob.size < 1200) {
          vlog("rec-too-small");
          if (!recorderRef.current) startRecording();
          return;
        }
        earcon();
        setTranscribing(true);
        transcribingRef.current = true;
        try {
          const buf = await blob.arrayBuffer();
          let bin = "";
          const bytes = new Uint8Array(buf);
          const CHUNK = 0x8000;
          for (let i = 0; i < bytes.length; i += CHUNK)
            bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
          vlog("stt-req", `${Math.round(blob.size / 1024)}kb`);
          const res = await sendJSON("/api/transcribe", {
            audio: btoa(bin),
            mime: blob.type,
          });
          const data = await res.json();
          if (res.ok && data.text) {
            vlog("stt-done", `${String(data.text).length}ch`);
            send(data.text);
          } else {
            vlog("stt-empty", String(res.status));
            if (!recorderRef.current) startRecording();
          }
        } catch (err) {
          vlog("stt-fail", err instanceof Error ? err.name : "?");
          if (!recorderRef.current) startRecording();
        } finally {
          setTranscribing(false);
          transcribingRef.current = false;
        }
      };
      recorderRef.current = rec;
      micPendingRef.current = false;
      micFailsRef.current = 0;
      rec.start();
      setRecording(true);
      if (voiceModeRef.current) attachVad(stream);
    } catch (err) {
      micPendingRef.current = false;
      micFailsRef.current += 1;
      setRecording(false);
      if (voiceModeRef.current) {
        vlog("mic-fail", err instanceof Error ? err.name : "?");
        setTimeout(() => {
          if (
            voiceModeRef.current &&
            !recorderRef.current &&
            !transcribingRef.current
          )
            startRecording();
        }, 1200);
      }
    }
  }

  function attachVad(stream: MediaStream, forceOwn = false) {
    try {
      let vctx = forceOwn ? new AudioContext() : ensureAudioCtx();
      let src: MediaStreamAudioSourceNode;
      try {
        src = vctx.createMediaStreamSource(stream);
      } catch {
        vctx = new AudioContext();
        src = vctx.createMediaStreamSource(stream);
      }
      const proc = vctx.createScriptProcessor(2048, 1, 1);
      const gain = vctx.createGain();
      gain.gain.value = 0;
      let spokeAt = 0;
      let quietAt = 0;
      let zeroStreak = 0;
      const started = performance.now();
      proc.onaudioprocess = (e) => {
        e.outputBuffer.getChannelData(0).fill(0);
        if (!silenceRef.current) return;
        const buf = e.inputBuffer.getChannelData(0);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        const rms = Math.sqrt(sum / buf.length);
        if (rms === 0) {
          zeroStreak += 1;
          if (zeroStreak === 40 && !silenceRef.current.own) {
            vlog("vad-dead", "rebuilding on dedicated ctx");
            stopVad();
            attachVad(stream, true);
            return;
          }
        } else {
          zeroStreak = 0;
        }
        if (ringRef.current)
          ringRef.current.style.transform = `scale(${
            1.06 + Math.min(rms * 2.5, 0.35) * 2.2
          })`;
        const now = performance.now();
        if (now - started < 250) return;
        if (rms > 0.02) {
          if (!spokeAt) spokeAt = now;
          quietAt = 0;
        } else if (spokeAt && !quietAt) {
          quietAt = now;
        }
        if (
          (spokeAt && quietAt && now - quietAt > 300) ||
          (!spokeAt && now - started > 8000)
        ) {
          vlog("vad-stop", spokeAt ? "speech" : "no-speech");
          stopRecording();
        }
      };
      src.connect(proc);
      proc.connect(gain);
      gain.connect(vctx.destination);
      silenceRef.current = {
        ctx: vctx,
        src,
        proc,
        gain,
        own: vctx !== audioCtxRef.current,
      };
    } catch {
      // no level meter — the Owner taps the orb to stop; everything else works
    }
  }

  function stopVad() {
    if (silenceRef.current) {
      const s = silenceRef.current;
      s.proc.onaudioprocess = null;
      try {
        s.src.disconnect();
        s.proc.disconnect();
        s.gain.disconnect();
      } catch {
        // already disconnected
      }
      if (s.own) s.ctx.close().catch(() => {});
      silenceRef.current = null;
    }
  }

  function stopRecording() {
    stopVad();
    recorderRef.current?.stop();
    recorderRef.current = null;
    setRecording(false);
  }

  async function send(text: string) {
    const body = text.trim();
    if (!body) return;
    if (busyRef.current) {
      vlog("busy-preempt");
      stopPlayback();
      await new Promise((r) => setTimeout(r, 150));
      if (busyRef.current) {
        vlog("busy-drop");
        if (!recorderRef.current) startRecording();
        return;
      }
    }
    setBusy(true);
    busyRef.current = true;
    try {
      await sendStreaming(body);
    } catch (err) {
      vlog("send-fail", err instanceof Error ? err.name : "?");
      if (voiceModeRef.current && !recorderRef.current) startRecording();
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
  }

  async function sendStreaming(body: string) {
    vlog("chat-req");
    const ac = new AbortController();
    streamAbortRef.current = ac;
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversationId: conversationIdRef.current,
        message: body,
        temporary: false,
        voice: true,
        stream: true,
        pageContext: pageContext(),
      }),
      signal: ac.signal,
    });
    if (!res.ok || !res.body) throw new Error(`status ${res.status}`);
    const seq = speechBegin();
    let sBuf = "";
    let chunkCount = 0;
    const pushSpeech = (raw: string) => {
      const clean = stripForSpeech(raw);
      if (!clean) return;
      if (chunkCount === 0) vlog("first-sentence", `${clean.length}ch`);
      chunkCount += 1;
      speechEnqueue(clean, seq);
    };
    const feed = (delta: string) => {
      sBuf += delta;
      for (;;) {
        const re = /[.!?…]["')\]]*\s/g;
        const bounds: number[] = [];
        let m: RegExpExecArray | null;
        while ((m = re.exec(sBuf))) {
          const prev = sBuf[m.index - 1] ?? "";
          if (m[0][0] === "." && /\d/.test(prev)) continue;
          bounds.push(m.index + m[0].length);
        }
        let cut = -1;
        if (chunkCount === 0) {
          const cm = /[,;:—]\s/.exec(sBuf);
          const clause = cm && cm.index >= 12 ? cm.index + cm[0].length : -1;
          if (bounds.length && (clause === -1 || bounds[0] <= clause + 60)) {
            cut = bounds[0];
          } else if (clause !== -1) {
            cut = clause;
          }
        } else if (bounds.length && sBuf.length >= 300) {
          const fit = bounds.filter((b) => b <= 420);
          cut = fit.length ? fit[fit.length - 1] : bounds[0];
        }
        if (cut === -1) return;
        pushSpeech(sBuf.slice(0, cut));
        sBuf = sBuf.slice(cut);
      }
    };
    let finalDone: StreamEvent["done"] | null = null;
    try {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let pending = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += dec.decode(value, { stream: true });
        const events = pending.split("\n\n");
        pending = events.pop() ?? "";
        for (const evt of events) {
          const line = evt.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          let obj: StreamEvent;
          try {
            obj = JSON.parse(line.slice(6)) as StreamEvent;
          } catch {
            continue;
          }
          if (typeof obj.delta === "string") {
            feed(obj.delta);
          } else if (obj.done) {
            finalDone = obj.done;
          } else if (obj.error) {
            throw new Error(obj.error);
          }
        }
      }
      if (sBuf.trim()) pushSpeech(sBuf);
      speechEnd(seq);
      if (!finalDone) throw new Error("stream ended early");
      vlog("chat-done", `${finalDone.reply.content.length}ch`);
      conversationIdRef.current = finalDone.conversationId;
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        vlog("stream-aborted");
      } else {
        vlog("chat-fail", err instanceof Error ? err.message : "?");
        speechEnd(seq);
        if (voiceModeRef.current && !recorderRef.current) startRecording();
      }
    } finally {
      if (streamAbortRef.current === ac) streamAbortRef.current = null;
    }
  }

  const thinking = busy || transcribing || rtBusy;
  const label = speaking
    ? "Speaking"
    : thinking
      ? "Thinking"
      : "Listening";

  // a.86: the Voice diagnostics switch lives in Settings (localStorage, per
  // device). Read once per voice session; it only changes the pill's wording.
  useEffect(() => {
    if (!voiceMode) return;
    try {
      setDiagnostics(window.localStorage.getItem("atlas-voice-diag") === "1");
    } catch {
      // private mode - diagnostics stay off
    }
  }, [voiceMode]);

  // a.86: ElevenLabs minutes. Polled while a call is on the EL engine; the
  // estimate uses the measured 550 credits/min (voicecost.ts), not the
  // published 1,000. One spoken warning per call at five minutes, through
  // the browser's own voice so it cannot depend on the engine that is about
  // to run out.
  useEffect(() => {
    if (!voiceMode || engineLive !== "el") return;
    let alive = true;
    const read = async () => {
      try {
        const r = await fetch("/api/agents/token", { cache: "no-store" });
        if (!r.ok) return;
        const q = (await r.json()) as {
          configured?: boolean;
          remaining?: number;
          limit?: number;
        };
        if (!alive || !q.configured || typeof q.remaining !== "number") return;
        const mins = elMinutes(Math.max(0, q.remaining));
        setElMinutesLeft(mins);
        if (shouldSpeakWarning(mins, warnedRef.current)) {
          warnedRef.current = true;
          vlog("el-minutes-warning", String(mins));
          try {
            const u = new SpeechSynthesisUtterance(minutesWarning(mins));
            window.speechSynthesis?.speak(u);
          } catch {
            // no browser TTS - the pill still says it
          }
        }
      } catch {
        // unreadable this minute; keep the last value
      }
    };
    void read();
    const id = setInterval(read, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
    // vlog is a stable closure over refs; listing it would re-arm the poll every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceMode, engineLive]);
  // a.19: name the engine on the pill while she is live, so an A/B is a
  // glance rather than a guess about which voice is actually talking. The
  // failover note already names it, so the two never crowd the row together.
  // a.30 - while paused the pill says one thing and one thing only.
  // Ambiguity here reads as "did it hang up on me again?", which is the
  // sorest point in this whole feature.
  // a.54: a keyboard route out. Until now the ONLY way to pause or end a
  // spoken conversation was to click a 44px target - and this is the one
  // screen the Owner uses hands-free, sometimes from across the room. Escape
  // pauses; Escape again ends. Two presses to hang up, deliberately, so a
  // stray keystroke does not drop a call mid-sentence.
  useEffect(() => {
    if (!voiceMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (paused) setVoice(false);
      else togglePause();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [voiceMode, paused, togglePause, setVoice]);

  // The spoken way out: saying "that's all, hang up" ends the call. Both engines
  // log every user turn through voiceTurn(), so one listener covers rt and el.
  // hangup.ts is strict (the whole utterance must be the command), so ordinary
  // sentences that happen to contain those words never drop a call.
  // setVoice is rebuilt every render, so the listener reads it through a ref and
  // subscribes once per call instead of once per render.
  const hangUpRef = useRef(setVoice);
  useEffect(() => {
    hangUpRef.current = setVoice;
  });
  useEffect(() => {
    if (!voiceMode) return;
    return onVoiceTurn((role, text) => {
      if (role !== "user" || !isHangUpPhrase(text)) return;
      vlog("voice-hangup-phrase");
      hangUpRef.current(false);
    });
  }, [voiceMode]);

  // a.86: one pure function decides the wording (voicestatus.ts, tested).
  const statusText = pillText({
    paused,
    label,
    engine: engineLive,
    failedOver,
    diagnostics,
    minutes: engineLive === "el" ? elMinutesLeft : null,
  });
  const band = engineLive === "el" ? minutesBand(elMinutesLeft) : "ok";

  return (
    <div
      role="region"
      aria-label="Voice conversation"
      className={cn(
        "voice-dock fixed right-3 z-[45] flex flex-col items-end gap-2",
        "bottom-[calc(9.5rem+env(safe-area-inset-bottom))] lg:bottom-6 lg:right-6",
        !voiceMode && "dock-idle"
      )}
    >
      {/* a.55: an EMPTY live region, mounted whether or not voice is on.
          A live region only announces changes that happen while it is
          ALREADY in the document. a.54 put aria-live on the status pill,
          which does not exist until voice starts - so the region and its
          first text appeared in the same render and the opening state was
          silently dropped. Verified live: zero [aria-live] nodes on the page
          while idle. This one is always here; only its text changes. */}
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {voiceMode ? statusText : ""}
      </span>
      {voiceMode && (
        <div className="voice-controls">
          {engineNote && (
            <span className="voice-note" title={engineNote}>
              {engineNote}
            </span>
          )}
          {/* Visual only - the announcement is the always-mounted live region
            at the root of the dock. Marked hidden so a screen reader does
            not read the same state twice. */}
          <span aria-hidden="true" className="voice-pill" data-band={band}>
            {statusText}
          </span>
          <button
            onClick={togglePause}
            className="voice-btn"
            aria-label={paused ? "Resume voice conversation" : "Pause voice conversation"}
            aria-pressed={paused}
            title={paused ? "Resume" : "Pause"}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              {paused ? (
                <path d="M8 5l11 7-11 7V5z" strokeLinejoin="round" />
              ) : (
                <path d="M9 5v14M15 5v14" strokeLinecap="round" />
              )}
            </svg>
          </button>
          <button
            onClick={() => setVoice(false)}
            className="voice-btn voice-btn-end"
            aria-label="End voice conversation"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      )}
      <button
        ref={orbRef}
        onClick={() =>
          voiceMode
            ? paused
              ? void resumeVoice()
              : interruptOrFinish()
            : setVoice(true)
        }
        className="voice-orb-btn flex items-center justify-center outline-none"
        aria-label={
          voiceMode
            ? paused
              ? "Paused — tap to resume"
              : "ATLAS voice orb — tap to interrupt or finish"
            : "Start voice conversation with ATLAS"
        }
        title={
          voiceMode
            ? paused
              ? "Paused — tap to resume"
              : "Tap to jump in"
            : "Talk to ATLAS"
        }
      >
        <div
          ref={ringRef}
          aria-hidden="true"
          className={cn(
            "voice-ring",
            !paused && (recording || hearing) && "voice-ring-on"
          )}
        />
        <div
          aria-hidden="true"
          className={cn(
            "voice-orb",
            // a.30: unmistakably not listening. The words beside it carry the
            // meaning; this just stops it looking live.
            paused && "opacity-40 saturate-50",
            speaking
              ? "orb-speaking"
              : thinking
                ? "orb-thinking"
                : voiceMode
                  ? "orb-listening"
                  : ""
          )}
        />
      </button>
    </div>
  );
}
