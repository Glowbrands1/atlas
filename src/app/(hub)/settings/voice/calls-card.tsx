"use client";

import { useState } from "react";
import { sendJSON, timeAgo } from "@/components/ui";
import { Card } from "../parts";
import type { VoiceEvent } from "../types";

/** How much of a conversation record is rendered. Their payloads are large. */
const MAX_JSON = 12_000;

/**
 * ElevenLabs' own record of each call, plus ATLAS's durable voice log.
 *
 * The call list is loaded ON DEMAND rather than on mount, and that is not
 * laziness: it is a paid API call to a third party, and opening the Voice
 * room to change a slider should not spend a request fetching a transcript
 * nobody asked for.
 *
 * "When a call goes wrong, this is the witness that does not forget" — the
 * log below it used to live in one server instance's memory and lose
 * everything on a cold start, which is why it is durable now.
 */
export default function CallsCard({
  diag,
  events,
}: {
  diag: boolean;
  events: VoiceEvent[] | null;
}) {
  const [calls, setCalls] = useState<Record<string, unknown>[] | null>(null);
  const [openCall, setOpenCall] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(false);

  async function loadCalls() {
    setLoading(true);
    setCalls([]);
    try {
      const r = await sendJSON("/api/agents/setup", { op: "conversations", limit: 12 });
      if (!r.ok) return;
      const d = (await r.json()) as { conversations?: Record<string, unknown>[] };
      setCalls(d.conversations ?? []);
    } finally {
      setLoading(false);
    }
  }

  async function openConversation(id: string) {
    const r = await sendJSON("/api/agents/setup", { op: "conversation", id });
    if (!r.ok) return;
    const d = (await r.json()) as { conversation?: Record<string, unknown> };
    setOpenCall(d.conversation ?? null);
  }

  // Newest first, capped. The log is append-only and grows without limit.
  const recent = (events ?? []).slice(-60).reverse();

  return (
    <>
      <Card
        title="Recent calls, from ElevenLabs itself"
        labelledBy="set-calls-h"
        action={
          <button
            type="button"
            className="set-btn set-btn--ghost set-btn--small"
            onClick={loadCalls}
            disabled={loading}
          >
            {loading ? "Loading…" : "Load"}
          </button>
        }
      >
        <p className="set-note">
          Their own record of each call — what she heard, what she said, how long it lasted and how
          it ended. When a call goes wrong, this is the witness that does not forget.
        </p>

        {calls && calls.length === 0 && !loading && (
          <p className="set-empty">No calls recorded.</p>
        )}

        {calls && calls.length > 0 && (
          <div className="set-items">
            {calls.map((c, i) => {
              const id = String(c.conversation_id ?? "");
              const started = Number(c.start_time_unix_secs ?? 0);
              return (
                <button
                  key={id || i}
                  type="button"
                  className="set-choice"
                  onClick={() => openConversation(id)}
                >
                  <span className="set-choice-text set-truncate">
                    {started ? new Date(started * 1000).toLocaleString() : id.slice(0, 12)}
                  </span>
                  <span className="set-item-amount">
                    {String(c.call_duration_secs ?? "?")}s · {String(c.message_count ?? "?")} turns ·{" "}
                    {String(c.status ?? "")}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {openCall && (
          <>
            <h3 className="set-subhead">The call</h3>
            <div className="set-actions">
              <button
                type="button"
                className="set-btn set-btn--quiet"
                onClick={() => setOpenCall(null)}
              >
                Close
              </button>
            </div>
            <pre className="set-pre set-pre--tall">
              {JSON.stringify(openCall, null, 1).slice(0, MAX_JSON)}
            </pre>
          </>
        )}
      </Card>

      {diag && (
        <Card title="Voice log" labelledBy="set-voicelog-h">
          <p className="set-note">
            Durable since a.22 — it used to live in one server instance&apos;s memory and forget.
          </p>
          {recent.length === 0 ? (
            <p className="set-empty">Nothing logged yet.</p>
          ) : (
            <div className="set-log">
              <table className="set-table">
                <caption className="sr-only">Voice pipeline events, newest first</caption>
                <tbody>
                  {recent.map((e, i) => (
                    <tr key={i}>
                      <td className="set-when">{timeAgo(e.at)}</td>
                      <td className="set-stage">{e.stage}</td>
                      <td>{e.detail ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </>
  );
}
