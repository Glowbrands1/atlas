"use client";

import { useEffect, useState } from "react";
import { getJSON } from "@/components/ui";
import { engineNow } from "@/lib/agents";
import { Card, Pill } from "../parts";
import type { EngineStat } from "../types";

const ENGINES = [
  {
    id: "rt" as const,
    name: "Built-in (OpenAI realtime)",
    blurb:
      "Speaks for herself and calls the Claude brain only when she needs your world. Fastest, pay as you go, no monthly floor.",
  },
  {
    id: "el" as const,
    name: "ElevenLabs",
    blurb:
      "Her designed voice, every turn routed through the Claude brain. Richer accent, capped monthly minutes.",
  },
];

/**
 * Which engine speaks, and the measured case for the choice.
 *
 * The choice is stored per DEVICE, in localStorage — it is not a server
 * setting, because "which voice do I want on this laptop" is not the same
 * question as "which voice does ATLAS use". Every write is wrapped: Safari in
 * private mode throws on localStorage, and a settings page that crashes
 * rather than failing to persist a preference is worse than one that just
 * forgets.
 */
export default function EngineCard({
  diag,
  onDiagChange,
}: {
  diag: boolean;
  onDiagChange: (next: boolean) => void;
}) {
  const [engine, setEngine] = useState<"rt" | "el">("rt");
  /*
   * Minutes left on the demotion window, resolved WHEN IT IS READ rather
   * than during render. Storing the epoch deadline and subtracting
   * Date.now() in the markup reads the clock on every render pass, so the
   * same fact renders a different number each time React happens to
   * re-run. 0 means the engine is not set aside.
   */
  const [demotedMins, setDemotedMins] = useState(0);
  const [compare, setCompare] = useState<EngineStat[] | null>(null);

  useEffect(() => {
    try {
      setEngine(engineNow());
      const until = Number(window.localStorage.getItem("atlas-el-until") ?? 0);
      const left = until - Date.now();
      setDemotedMins(left > 0 ? Math.max(1, Math.round(left / 60_000)) : 0);
    } catch {
      // private mode — the default shown is right for a device with no choice
    }
    getJSON<{ engines: EngineStat[] }>("/api/voicelog?compare=1")
      .then((d) => setCompare(d.engines ?? []))
      .catch(() => setCompare([]));
  }, []);

  function pick(id: "rt" | "el") {
    try {
      window.localStorage.setItem("atlas-el", id === "el" ? "1" : "0");
      window.localStorage.setItem("atlas-rt", "1");
      window.localStorage.removeItem("atlas-el-until");
    } catch {
      // the choice just will not persist
    }
    setEngine(id);
    setDemotedMins(0);
  }

  function clearDemotion() {
    try {
      window.localStorage.removeItem("atlas-el-until");
    } catch {
      // nothing to clear
    }
    setDemotedMins(0);
  }

  return (
    <Card title="Engine" labelledBy="set-engine-h">
      <p className="set-note">
        Whichever you pick is the default. The other is the automatic backup: if the default drops
        mid-call, ATLAS moves to it rather than going quiet, and the dropped engine is set aside for
        thirty minutes instead of forever.
      </p>

      <div className="set-choices">
        {ENGINES.map((e) => {
          const on = engine === e.id;
          return (
            <button
              key={e.id}
              type="button"
              className="set-choice"
              aria-pressed={on}
              onClick={() => pick(e.id)}
            >
              <span className="set-choice-text">
                <b>{e.name}</b>
                <span>{e.blurb}</span>
              </span>
              {/* The word is the signal; the tint and the inset rule are the
                  second and third. A selected card that only differed by
                  background says nothing on a greyscale print. */}
              <Pill tone={on ? "accent" : undefined}>{on ? "default" : "backup"}</Pill>
            </button>
          );
        })}
      </div>

      {demotedMins > 0 && (
        <div className="set-callout" data-tone="warn">
          <p>
            <b>Set aside. </b>
            ElevenLabs is out for another {demotedMins} minutes after a failure on this device.
          </p>
          <button type="button" className="set-btn set-btn--ghost set-btn--small" onClick={clearDemotion}>
            Clear
          </button>
        </div>
      )}

      <div className="set-switch-row">
        <span className="set-switch-text">
          <b>Voice diagnostics</b>
          <span>
            Show the engine name on the call pill, the measured engine comparison and the raw event
            log. Off, the pill just says Listening, Thinking, Speaking — or Backup voice.
          </span>
        </span>
        <button
          type="button"
          role="switch"
          className="set-switch"
          aria-checked={diag}
          aria-label="Voice diagnostics"
          onClick={() => onDiagChange(!diag)}
        />
      </div>

      {diag && compare && compare.length > 0 && (
        <>
          <h3 className="set-subhead">Measured so far</h3>
          <div className="set-rows">
            {compare.map((c) => (
              <div key={c.engine} className="set-row">
                <span className="set-label">
                  {c.engine === "el" ? "ElevenLabs" : "Built-in"}
                </span>
                <span className="set-value">
                  {c.ttfa ? (c.ttfa / 1000).toFixed(1) + "s to reply" : "—"} ·{" "}
                  {c.brevity !== null ? c.brevity + "% brief" : "—"} · {c.brain_calls} brain calls ·{" "}
                  {c.turns} turns / {c.sessions} sessions
                </span>
              </div>
            ))}
          </div>
          <p className="set-fine">
            Time to first word after you stop talking, how often she answered in ten words or fewer,
            and how many turns actually consulted your world. Last 30 days. Compare like for like —
            a turn answered from her own head is faster and means less.
          </p>
        </>
      )}
    </Card>
  );
}
