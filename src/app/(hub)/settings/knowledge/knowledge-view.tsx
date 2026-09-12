"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { getJSON, sendJSON } from "@/components/ui";
import type { Status } from "@/lib/types";
import { Card, Row, RoomHead, Rows } from "../parts";

/**
 * What she remembers, and how it is kept clean.
 *
 * The duplicate scan reports clusters rather than deleting anything, and the
 * copy says why: over-saving is a PROMPT problem, not a data problem. A
 * button that silently merged memories would fix the symptom every night and
 * hide the extraction prompt that keeps causing it.
 */
export default function KnowledgeView() {
  const [status, setStatus] = useState<Status | null>(null);
  const [dupes, setDupes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getJSON<Status>("/api/status").then(setStatus).catch(() => {});
  }, []);

  async function scan() {
    setBusy(true);
    try {
      const r = await sendJSON("/api/checkup", { op: "run", step: "memory" });
      const d = (await r.json()) as { metrics?: { duplicates?: string[] } };
      setDupes(d.metrics?.duplicates ?? []);
    } catch {
      setDupes([]);
    } finally {
      setBusy(false);
    }
  }

  const counts = [
    { label: "memories", n: status?.memory.memories },
    { label: "projects", n: status?.memory.projects },
    { label: "preferences", n: status?.memory.preferences },
  ];

  return (
    <>
      <RoomHead
        title="Knowledge"
        blurb="What she remembers, how it gets there, and how it is kept from doubling."
      />

      <Card title="What she knows" labelledBy="set-knows-h">
        <dl className="set-counts">
          {counts.map((c) => (
            <div key={c.label} className="set-count">
              {/* "—" rather than 0 while the request is in flight. Zero
                  memories is a real and alarming state; a pending fetch is
                  neither, and rendering it as zero invents an alarm. */}
              <dd>{c.n ?? "—"}</dd>
              <dt>{c.label}</dt>
            </div>
          ))}
        </dl>

        <Rows>
          <Row label="Extraction" value="every conversation, as it happens" />
          <Row label="Consolidation" value="nightly at 3:00 AM Central" />
          <Row
            label="Retrieval"
            value="full-text search, embeddings and recency, on every turn"
          />
        </Rows>

        <div className="set-actions">
          <Link href="/memory" className="set-btn set-btn--ghost">
            Browse memories
          </Link>
          <button type="button" className="set-btn set-btn--ghost" onClick={scan} disabled={busy}>
            {busy ? "Scanning…" : "Scan for duplicates"}
          </button>
        </div>

        {dupes &&
          (dupes.length === 0 ? (
            <p className="set-value" data-tone="ok">
              No duplicate clusters found.
            </p>
          ) : (
            <>
              <p className="set-value" data-tone="warn">
                {dupes.length} clusters of near-identical memories
              </p>
              <div className="set-list">
                {dupes.map((d, i) => (
                  <span key={i} className="set-truncate">
                    {d}
                  </span>
                ))}
              </div>
              <p className="set-fine">
                Over-saving is a prompt problem, not a data problem — the fix is to tighten the
                extraction prompt so a restatement does not become a new memory.
              </p>
            </>
          ))}
      </Card>
    </>
  );
}
