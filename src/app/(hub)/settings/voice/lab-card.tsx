"use client";

import { useEffect, useState } from "react";
import { sendJSON } from "@/components/ui";
import { Callout, Card } from "../parts";
import type { ElConfig } from "../types";
import { CLIENT_RATE, EAGERNESS, FORMATS, MODELS, formatMismatches } from "./constants";

/** The writer, injected so a test can drive a refusal without a network. */
export type ApplyFn = (payload: Record<string, unknown>) => Promise<{ ok: boolean; status?: number }>;

const SLIDERS = [
  { key: "stability" as const, label: "Stability", min: 0, max: 1, step: 0.5, hint: "0 creative · 0.5 natural · 1 robust" },
  { key: "similarity" as const, label: "Similarity", min: 0, max: 1, step: 0.05, hint: "how tightly she holds the designed voice" },
  { key: "speed" as const, label: "Speed", min: 0.7, max: 1.2, step: 0.05, hint: "1 is her natural pace" },
];

/**
 * The voice lab — the only card in the workspace that writes to a third
 * party, and the one card whose mistake is inaudible until a call goes
 * wrong.
 *
 * THE MISMATCH GUARD IS THE POINT. Picking pcm_16000 while the browser
 * decodes at 24 kHz does not error: she just plays back slow and low, on
 * every call, and nothing in the app says so. Applying that combination is
 * BLOCKED here rather than warned about, because EL_OUT_RATE in
 * src/lib/agents.ts has to change in the same release for it to be correct,
 * and a warning is something a person clicks past.
 *
 * The form seeds itself from the live agent configuration and re-seeds when
 * that configuration changes. It does NOT re-seed on every render — a form
 * that overwrites what you are typing every time a poll returns is a form
 * you cannot use.
 */
export default function LabCard({
  cfg,
  onApplied,
  apply: injectedApply,
}: {
  cfg: ElConfig | null;
  onApplied: () => void;
  apply?: ApplyFn;
}) {
  const [model, setModel] = useState("eleven_v3_conversational");
  const [format, setFormat] = useState("pcm_24000");
  const [stability, setStability] = useState(0.5);
  const [similarity, setSimilarity] = useState(0.8);
  const [speed, setSpeed] = useState(1);
  const [expressive, setExpressive] = useState(true);
  const [firstMessage, setFirstMessage] = useState("");
  const [eagerness, setEagerness] = useState("eager");
  const [fillers, setFillers] = useState(true);
  const [applying, setApplying] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  // Seeded from the agent, keyed on the agent object. A new object means a
  // reload actually happened; a re-render with the same one leaves the form
  // — and anything half-typed in it — alone.
  useEffect(() => {
    if (!cfg) return;
    if (typeof cfg.model === "string") setModel(cfg.model);
    if (typeof cfg.outputFormat === "string") setFormat(cfg.outputFormat);
    if (typeof cfg.stability === "number") setStability(cfg.stability);
    if (typeof cfg.similarity === "number") setSimilarity(cfg.similarity);
    if (typeof cfg.speed === "number") setSpeed(cfg.speed);
    if (typeof cfg.expressive === "boolean") setExpressive(cfg.expressive);
    if (typeof cfg.firstMessage === "string") setFirstMessage(cfg.firstMessage);
    if (typeof cfg.eagerness === "string") setEagerness(cfg.eagerness);
    if (cfg.softTimeout) setFillers((cfg.softTimeout.timeout_seconds ?? -1) > 0);
  }, [cfg]);

  const sliderValues = { stability, similarity, speed };
  const sliderSetters = { stability: setStability, similarity: setSimilarity, speed: setSpeed };
  const mismatch = formatMismatches(format);

  const apply: ApplyFn =
    injectedApply ??
    (async (payload) => {
      const r = await sendJSON("/api/agents/setup", payload);
      return (await r.json()) as { ok: boolean; status?: number };
    });

  async function onApply() {
    setApplying(true);
    setNote(null);
    try {
      const d = await apply({
        op: "apply",
        model,
        format,
        stability,
        similarity,
        speed,
        expressive,
        eagerness,
        fillers,
        firstMessage: firstMessage.slice(0, 200),
      });
      setNote(
        d.ok
          ? "Applied. It takes effect on the next call."
          : "ElevenLabs refused the change (" + String(d.status) + ")."
      );
      onApplied();
    } catch {
      setNote("Could not reach the agent.");
    } finally {
      setApplying(false);
    }
  }

  return (
    <Card title="Voice lab" labelledBy="set-lab-h">
      <p className="set-note">
        These write straight to the agent — no deploy, no commit. If v3 feels slow to answer, drop
        to Flash v2.5 and listen again.
      </p>

      <div className="set-fields">
        <label className="set-field">
          <span>Speech model</span>
          <select className="set-select" value={model} onChange={(e) => setModel(e.target.value)}>
            {MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>

        <label className="set-field">
          <span>Audio format</span>
          <select className="set-select" value={format} onChange={(e) => setFormat(e.target.value)}>
            {FORMATS.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </label>

        {SLIDERS.map((s) => (
          <label key={s.key} className="set-field">
            <span className="set-field-head">
              {s.label}
              {/* Tabular, because the three of them sit in a column and a
                  proportional 1 is half the width of a proportional 0. */}
              <span className="set-field-value">{sliderValues[s.key]}</span>
            </span>
            <input
              className="set-range"
              type="range"
              min={s.min}
              max={s.max}
              step={s.step}
              value={sliderValues[s.key]}
              onChange={(e) => sliderSetters[s.key](Number(e.target.value))}
            />
            <span className="set-field-hint">{s.hint}</span>
          </label>
        ))}

        <label className="set-field">
          <span>How soon she takes her turn</span>
          <select
            className="set-select"
            value={eagerness}
            onChange={(e) => setEagerness(e.target.value)}
          >
            {EAGERNESS.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
          <span className="set-field-hint">
            Six of the nine seconds you waited on 8/18 were spent here.
          </span>
        </label>

        <div className="set-stack">
          <label className="set-check">
            <input
              type="checkbox"
              checked={expressive}
              onChange={(e) => setExpressive(e.target.checked)}
            />
            Expressive mode
          </label>
          <label className="set-check">
            <input
              type="checkbox"
              checked={fillers}
              onChange={(e) => setFillers(e.target.checked)}
            />
            Say something while she thinks
          </label>
        </div>

        <label className="set-field set-field--wide">
          <span>She opens the call with</span>
          <input
            className="set-input"
            value={firstMessage}
            onChange={(e) => setFirstMessage(e.target.value)}
            maxLength={200}
          />
          <span className="set-field-hint">
            Keep it under ten words — that is the brevity gate she is measured against.
          </span>
        </label>
      </div>

      {mismatch && (
        <Callout tone="danger" word="Blocked">
          {format} does not match the {CLIENT_RATE} Hz the app decodes at. Applying it would make her play
          back slow and low — <code>EL_OUT_RATE</code> in <code>src/lib/agents.ts</code> has to
          change in the same release, so this combination is refused here on purpose.
        </Callout>
      )}

      <div className="set-actions">
        <button type="button" className="set-btn" onClick={onApply} disabled={applying || mismatch}>
          {applying ? "Applying…" : "Apply to the agent"}
        </button>
        {note && <span className="set-note" role="status">{note}</span>}
      </div>
    </Card>
  );
}
