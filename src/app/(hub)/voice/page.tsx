"use client";

// a.123 - the Voice tab. ATLAS's voice used to live in an orb pinned to the
// corner of every page (VoiceDock). The Owner asked for a place instead: a
// full page with a face, so talking to ATLAS is something you go and do,
// like every other top-level entry. The face is the "Presence" concept - the
// same one a companion app wears - and the engine underneath is
// unchanged: OpenAI realtime by default, ElevenLabs when selected in
// Settings > Voice, both talking to ATLAS's brain, tools and memory exactly
// as the orb did. New here: an opt-in wake word ("Hey ATLAS") that uses the
// browser's own speech recognition to start a call hands-free.

import { useCallback, useEffect, useRef, useState } from "react";
import styles from "./presence.module.css";
import { PresenceScene } from "./presence-scene";
import {
  onVoiceTurn,
  prefetchRealtimeToken,
  rtEnabled,
  startRealtime,
  stopRealtime,
  type RtHooks,
} from "@/lib/realtime";
import { elActive, elEnabled, elInterrupt, engineNow, startAgents, stopAgents } from "@/lib/agents";
import { isHangUpPhrase } from "@/lib/hangup";
import { isWakePhrase } from "@/lib/wake";
import { APP_VERSION } from "@/lib/version";

type CallState = "idle" | "connecting" | "live";
type Turn = { role: "user" | "assistant"; text: string };

const WAKE_KEY = "atlas-voice-wake";
const EFFECTS_KEY = "atlas-voice-effects";

export default function VoicePage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const orbRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<PresenceScene | null>(null);
  const barsRef = useRef<HTMLDivElement>(null);
  const convRef = useRef<number | null>(null);
  const t0Ref = useRef(0);
  const stateRef = useRef<CallState>("idle");

  const [call, setCall] = useState<CallState>("idle");
  const [speaking, setSpeaking] = useState(false);
  const [hearing, setHearing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [engine, setEngine] = useState<"rt" | "el">("rt");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [wake, setWake] = useState(false);
  const [wakeSupported, setWakeSupported] = useState(true);
  const [wakeHeard, setWakeHeard] = useState("");
  const [wakeNote, setWakeNote] = useState("");
  const [effects, setEffects] = useState(true);
  const [error, setError] = useState("");
  const lastLoudRef = useRef(0);

  // ── scene ───────────────────────────────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    const scene = new PresenceScene(canvas, () => {
      const s = stage.getBoundingClientRect();
      const o = orbRef.current?.getBoundingClientRect();
      return o ? { top: o.top - s.top, height: o.height } : { top: s.height * 0.2, height: s.height * 0.4 };
    });
    scene.onFrame = (level, t) => {
      const bars = barsRef.current?.children;
      if (!bars) return;
      for (let i = 0; i < bars.length; i++)
        (bars[i] as HTMLElement).style.height = `${3 + level * (5 + Math.sin(i * 0.8 + t * 5) * 4) * 2}px`;
    };
    sceneRef.current = scene;
    return () => {
      scene.destroy();
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    try {
      setWake(localStorage.getItem(WAKE_KEY) === "1");
      setEffects(localStorage.getItem(EFFECTS_KEY) !== "0");
    } catch {}
    setEngine(engineNow() === "el" && elEnabled() ? "el" : "rt");
    if (rtEnabled() && !(engineNow() === "el" && elEnabled())) prefetchRealtimeToken();
    return onVoiceTurn((role, text) => setTurns((prev) => [...prev.slice(-7), { role, text }]));
  }, []);

  useEffect(() => {
    if (sceneRef.current) sceneRef.current.effects = effects;
  }, [effects]);
  useEffect(() => {
    if (sceneRef.current) sceneRef.current.speaking = speaking;
  }, [speaking]);
  useEffect(() => {
    if (sceneRef.current) sceneRef.current.thinking = call === "connecting" || (busy && !speaking);
  }, [call, busy, speaking]);

  // ── engine hooks ───────────────────────────────────────────────────────
  const vlog = useCallback((stage: string, detail = "") => {
    const t = t0Ref.current ? Math.round(performance.now() - t0Ref.current) : 0;
    fetch("/api/voicelog", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ t, stage, detail: detail ? `voice-page: ${detail}` : "voice-page" }),
    }).catch(() => {});
  }, []);

  const setState = useCallback((s: CallState) => {
    stateRef.current = s;
    setCall(s);
  }, []);

  const buildHooks = useCallback(
    (): RtHooks => ({
      vlog,
      getConversationId: () => convRef.current,
      setConversationId: (id: number) => {
        convRef.current = id;
      },
      getPageContext: () => "The Owner is on the Voice page, talking to you face to face.",
      onState: (s) => {
        vlog("state", s);
        if (s === "closed") {
          setState("idle");
          setSpeaking(false);
          setHearing(false);
          setBusy(false);
        } else setState(s);
      },
      onBusy: (b) => setBusy(b),
      onSpeaking: (s) => setSpeaking(s),
      onLevel: (rms) => {
        sceneRef.current?.setLevel(rms);
        const now = performance.now();
        if (rms > 0.03) {
          lastLoudRef.current = now;
          setHearing(true);
        } else if (now - lastLoudRef.current > 450) setHearing(false);
      },
    }),
    [vlog, setState],
  );

  const start = useCallback(async () => {
    if (stateRef.current !== "idle") return;
    setError("");
    t0Ref.current = performance.now();
    const useEl = engineNow() === "el" && elEnabled();
    setEngine(useEl ? "el" : "rt");
    setState("connecting");
    try {
      await (useEl ? startAgents : startRealtime)(buildHooks());
    } catch (err) {
      const msg = err instanceof Error ? err.message : "could not start";
      vlog("start-fail", msg);
      setError(/permission|NotAllowed/i.test(msg) ? "Microphone permission was declined. Allow it in the browser and try again." : `The voice engine could not start: ${msg}`);
      setState("idle");
    }
  }, [buildHooks, setState, vlog]);

  const end = useCallback(() => {
    stopAgents();
    stopRealtime();
    setState("idle");
    setSpeaking(false);
    setHearing(false);
    setBusy(false);
    vlog("end", "by the Owner");
  }, [setState, vlog]);

  useEffect(() => () => end(), [end]); // leaving the page ends the call

  // ── wake word: the browser's own recognition, only while no call is live ─
  useEffect(() => {
    if (!wake || call !== "idle") return;
    const w = window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) {
      setWakeSupported(false);
      vlog("wake-unsupported");
      return;
    }
    vlog("wake-on");
    let stopped = false;
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = "en-US";
    rec.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const heard = e.results[i][0].transcript;
        setWakeNote(""); // hearing again, so an earlier "cannot reach the speech service" no longer applies
        setWakeHeard(heard.trim().slice(-60)); // on screen only; ambient speech is never logged
        if (isWakePhrase(heard)) {
          vlog("wake-match");
          stopped = true;
          try {
            rec.stop();
          } catch {}
          void start();
          return;
        }
      }
    };
    rec.onend = () => {
      if (!stopped) setTimeout(() => { try { rec.start(); } catch {} }, 400); // Chrome ends sessions on silence
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return; // normal churn
      vlog("wake-error", e.error);
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        stopped = true;
        setWakeNote("The wake word is blocked. Allow the microphone for this site in your browser, then switch the wake word off and on.");
      } else if (e.error === "network") {
        setWakeNote("Your browser’s speech service can’t be reached, so Hey ATLAS can’t hear you here. Use Chrome or Edge with internet, or press Start talking.");
      } else if (e.error === "audio-capture") {
        setWakeNote("No microphone was found for the wake word.");
      } else {
        setWakeNote("The wake word hit a browser error: " + e.error + ". Press Start talking instead.");
      }
    };
    try {
      rec.start();
    } catch {}
    return () => {
      stopped = true;
      rec.onend = null;
      try {
        rec.stop();
      } catch {}
    };
  }, [wake, call, start, vlog]);

  // "That’s all, hang up" ends the call. Both engines log every user turn through
  // voiceTurn(), so one listener covers rt and el. hangup.ts is strict, so ordinary
  // sentences containing those words never drop a call.
  useEffect(() => {
    if (call === "idle") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = onVoiceTurn((role, text) => {
      if (role !== "user" || timer || !isHangUpPhrase(text)) return;
      vlog("voice-hangup-phrase");
      // Let ATLAS's short goodbye be heard before the line closes.
      timer = setTimeout(() => end(), 1600);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [call, end, vlog]);

  const toggleWake = () => {
    const next = !wake;
    setWake(next);
    try {
      localStorage.setItem(WAKE_KEY, next ? "1" : "0");
    } catch {}
  };
  const toggleEffects = () => {
    const next = !effects;
    setEffects(next);
    try {
      localStorage.setItem(EFFECTS_KEY, next ? "1" : "0");
    } catch {}
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && stateRef.current !== "idle") end();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [end]);

  // ── text ────────────────────────────────────────────────────────────────
  const lastAssistant = [...turns].reverse().find((t) => t.role === "assistant")?.text ?? "";
  const lastUser = [...turns].reverse().find((t) => t.role === "user")?.text ?? "";
  const status =
    call === "connecting" ? "CONNECTING" : call === "live" ? (speaking ? "SPEAKING" : hearing ? "LISTENING" : busy ? "THINKING" : "LIVE") : wake ? "STANDING BY" : "STANDING BY";
  const heading =
    call === "connecting"
      ? "One moment."
      : call === "live"
        ? speaking
          ? "Here you are."
          : hearing
            ? "I'm listening."
            : busy
              ? "One moment."
              : "Go ahead."
        : "I'm here. Go ahead.";
  const message =
    error ||
    (call === "live" ? lastAssistant || "Speak naturally. I'm on the line." : lastAssistant || (wake && wakeSupported ? 'Say "Hey ATLAS" to start, or press Start talking.' : "Press Start talking, or switch the wake word on and just say \"Hey ATLAS\"."));
  const dotClass = call === "connecting" ? styles.connecting : speaking ? styles.speaking : hearing ? styles.hearing : "";

  return (
    <div ref={stageRef} className={styles.stage}>
      <canvas ref={canvasRef} className={styles.scene} aria-hidden="true" />
      <div className={styles.vignette} />
      <header className={styles.head}>
        <div className={styles.wordmark}>
          <span className={styles.mark}>A</span> ATLAS
          <span className={styles.divider} />
          <span className={styles.edition}>VOICE</span>
        </div>
        <div className={styles.topRight}>
          <span className={`${styles.micState} ${call !== "idle" || wake ? styles.live : ""}`}>{call !== "idle" ? "MIC LIVE" : wake && wakeSupported ? "LISTENING FOR HEY ATLAS" : "MIC OFF"}</span>
          <button type="button" className={`${styles.pill} ${wake ? styles.on : ""}`} onClick={toggleWake} aria-pressed={wake} title={wakeSupported ? "Start a call by saying Hey ATLAS" : "Wake word needs Chrome or Edge"}>
            ◉ <span>Wake word {wake ? "on" : "off"}</span>
          </button>
          <button type="button" className={`${styles.pill} ${effects ? styles.on : ""}`} onClick={toggleEffects} aria-pressed={effects} title="Toggle cinematic effects">
            ✧ <span>Effects {effects ? "on" : "off"}</span>
          </button>
        </div>
      </header>

      <main className={styles.main}>
        <div className={styles.eyebrow}>
          <span className={`${styles.dot} ${dotClass}`} />
          <span>{status}</span>
        </div>
        <div
          ref={orbRef}
          className={styles.orbSpace}
          aria-label="Animated voice-reactive orb"
          onClick={() => {
            if (call === "live" && elActive()) elInterrupt();
          }}
          title={call === "live" ? "Tap to interrupt" : ""}
        />
        <section className={styles.invitation}>
          <h1 className={styles.heading}>{heading}</h1>
          <p className={styles.you}>{lastUser ? `🎙 ${lastUser}` : ""}</p>
          <div className={styles.message} aria-live="polite">
            {message}
          </div>
          <div className={styles.controls}>
            {call === "idle" ? (
              <button type="button" className={styles.primary} onClick={() => void start()}>
                <svg viewBox="0 0 24 24" width="18" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                  <rect x="9" y="3" width="6" height="12" rx="3" />
                  <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8" />
                </svg>
                <span>Start talking</span>
              </button>
            ) : (
              <button type="button" className={`${styles.primary} ${styles.live}`} onClick={end}>
                ■ <span>{call === "connecting" ? "Cancel" : "End"}</span>
              </button>
            )}
            <button type="button" className={`${styles.secondary} ${wake ? styles.on : ""}`} onClick={toggleWake}>
              <span>{wake ? "Wake word on" : "Enable “Hey ATLAS”"}</span>
            </button>
          </div>
          <p className={styles.privacy}>
            {wake && wakeNote
              ? wakeNote
              : wake && wakeSupported
                ? `Listening for “Hey ATLAS”. ${wakeHeard ? `Heard: “${wakeHeard}”. ` : "Heard nothing yet. "}Esc ends a call, or say “hang up”.`
              : !wakeSupported
                ? "The wake word needs Chrome or Edge. Calls work everywhere."
                : "Your voice goes to the selected engine only during a call. Esc ends a call, or say “hang up”."}
          </p>
        </section>
      </main>

      <footer className={styles.foot}>
        <span>
          ATLAS <span className={styles.muted}>/</span> <span className={styles.muted}>VOICE</span>
        </span>
        <div ref={barsRef} className={styles.signal} aria-hidden="true">
          {Array.from({ length: 29 }, (_, i) => <i key={i} />)}
        </div>
        <span className={`${styles.footnote} ${call === "live" ? styles.ok : ""}`}>
          {engine === "el" ? "ELEVENLABS" : "OPENAI REALTIME"} <span className={styles.muted}>—</span> v{APP_VERSION}
        </span>
      </footer>
    </div>
  );
}

/** The subset of the Web Speech API this page uses (not in every TS lib). */
interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  start(): void;
  stop(): void;
}
