"use client";

import { Card, Callout, Row, Rows } from "../parts";
import type { ElConfig } from "../types";
import { CLIENT_RATE } from "./constants";

/**
 * What her voice is actually made of — the live agent configuration, read
 * back from ElevenLabs rather than from anything this app stores.
 *
 * Every row REPORTS; none of them assert. A field the vendor renames shows
 * as "—" instead of crashing the room, which is why ElConfig is a bag of
 * `unknown` and every read is narrowed here at the call site.
 *
 * Two rows are load-bearing rather than informational:
 *   · the output format, because a rate that disagrees with EL_OUT_RATE in
 *     src/lib/agents.ts makes her play back slow and low, and
 *   · the client event list, because without `ping` a live call has no
 *     keepalive and dies silently mid-sentence.
 * Both are toned AND say what is wrong in words.
 */
export default function MakeupCard({
  cfg,
  failed,
  voiceName,
}: {
  cfg: ElConfig | null;
  failed: boolean;
  voiceName: string | null;
}) {
  if (!cfg) {
    return (
      <Card title="What her voice is made of" labelledBy="set-makeup-h">
        <p className="set-empty">
          {failed ? "Could not read the agent." : "Reading the agent…"}
        </p>
      </Card>
    );
  }

  const outRate = Number(String(cfg.outputFormat ?? "").replace(/[^0-9]/g, ""));
  const rateOk = outRate === CLIENT_RATE;
  const events = Array.isArray(cfg.clientEvents) ? cfg.clientEvents : null;
  const missingPing = events !== null && !events.includes("ping");
  const filler = cfg.softTimeout && (cfg.softTimeout.timeout_seconds ?? -1) > 0;

  return (
    <Card title="What her voice is made of" labelledBy="set-makeup-h">
      <Rows>
        <Row
          label="Voice"
          value={(voiceName ?? "designed voice") + " · " + String(cfg.voiceId ?? "").slice(0, 10)}
        />
        <Row label="Speech model" value={String(cfg.model ?? "—")} />
        <Row label="Expression" value={cfg.expressive ? "expressive mode on" : "off"} />
        <Row label="Phoneme tags" value={cfg.phonemeTags ? "on" : "off"} />
        <Row
          label="Stability / similarity / speed"
          value={String(cfg.stability) + " / " + String(cfg.similarity) + " / " + String(cfg.speed)}
        />
        <Row label="Number and date reading" value={String(cfg.normalisation ?? "—")} />
        <Row
          label="She speaks at"
          value={String(cfg.outputFormat ?? "—") + " (the app decodes " + CLIENT_RATE + ")"}
          tone={rateOk ? "ok" : "warn"}
        />
        <Row
          label="She hears at"
          value={
            String(cfg.asrProvider ?? "—") +
            " · " +
            String(cfg.inputFormat ?? "—") +
            " · " +
            String(cfg.asrQuality ?? "")
          }
        />
        <Row
          label="Turn taking"
          value={
            String(cfg.turnModel ?? "—") +
            " · " +
            String(cfg.turnTimeout ?? "—") +
            "s · " +
            (cfg.speculativeTurn ? "predictive" : "reactive")
          }
        />
        <Row
          label="How soon she answers"
          value={String(cfg.eagerness ?? "—") + " eagerness"}
          tone={cfg.eagerness === "eager" ? "ok" : "warn"}
        />
        <Row
          label="Filler while she thinks"
          value={
            filler
              ? "after " +
                String(cfg.softTimeout?.timeout_seconds) +
                "s: " +
                String(cfg.softTimeout?.message ?? "")
              : "off — the line goes silent while she thinks"
          }
          tone={filler ? "ok" : "warn"}
        />
        <Row
          label="Words she is primed for"
          value={
            Array.isArray(cfg.keywords) && cfg.keywords.length
              ? cfg.keywords.length + " boosted"
              : "none"
          }
        />
        <Row label="Call length cap" value={String(cfg.maxDuration ?? "—") + "s"} />
        <Row
          label="Chat-only mode"
          value={cfg.textOnly ? "ON — she will never speak" : "off"}
          tone={cfg.textOnly ? "warn" : "ok"}
        />
        <Row
          label="Live events"
          value={events ? events.join(", ") : "—"}
          tone={missingPing ? "warn" : "ok"}
        />
        <Row label="She opens with" value={String(cfg.firstMessage ?? "—")} />
      </Rows>

      {missingPing && (
        <Callout tone="warn" word="No keepalive">
          The agent is not sending <code>ping</code>, so a live call has nothing holding the
          connection open. Apply the settings in the lab below to switch the full event set on.
        </Callout>
      )}
    </Card>
  );
}
