"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import DeepCheck from "@/components/deepcheck";
import { IconArrowUpRight } from "@/components/icons";
import { getJSON, sendJSON } from "@/components/ui";
import { engineNow } from "@/lib/agents";
import { APP_VERSION, VOICE_BUILD } from "@/lib/version";
import { elMinutes } from "@/lib/voicecost";
import type { Status } from "@/lib/types";
import { Card, Row, RoomHead, Rows, Tile, Tiles } from "./parts";
import { SECTIONS } from "./sections";
import type { Quota } from "./types";

/**
 * The Overview room — the one that answers "is any of this working".
 *
 * It reads four independent sources and it does NOT wait for all four. Each
 * lands into its own tile as it arrives, and a tile with nothing behind it
 * yet says "—" rather than 0. That distinction is the whole point: 0 brains
 * online is an outage, and "—" is a request that has not come back, and a
 * page that renders the second as the first is a page that invents outages.
 */
export default function OverviewView() {
  const [status, setStatus] = useState<Status | null>(null);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [deploy, setDeploy] = useState<string | null>(null);
  const [engine, setEngine] = useState<"rt" | "el">("rt");

  useEffect(() => {
    try {
      setEngine(engineNow());
    } catch {
      // Safari private mode throws on localStorage. The default shown is
      // still the correct answer for a device with no stored choice.
    }
    getJSON<Status>("/api/status").then(setStatus).catch(() => {});
    getJSON<Quota>("/api/agents/token").then(setQuota).catch(() => {});
    sendJSON("/api/admin/deploys", { op: "list", limit: 1 })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { deployments?: { state: string; sha: string }[] } | null) => {
        const x = d?.deployments?.[0];
        if (x) setDeploy(x.state + " · " + String(x.sha).slice(0, 7));
      })
      .catch(() => {});
  }, []);

  // The stub is excluded on purpose: it is the keyless last resort, so
  // counting it would report at least one brain online during a total outage.
  const online = status ? (status.providers ?? []).filter((p) => p.available && p.id !== "stub").length : null;

  const tiles: { caption: string; value: string }[] = [
    { caption: "Version", value: "v" + APP_VERSION },
    { caption: "Voice build", value: VOICE_BUILD },
    { caption: "Voice engine", value: engine === "el" ? "ElevenLabs" : "Built-in" },
    { caption: "Brains online", value: online === null ? "—" : String(online) },
    { caption: "Memories", value: status ? String(status.memory.memories) : "—" },
    { caption: "Projects", value: status ? String(status.memory.projects) : "—" },
    { caption: "Latest deploy", value: deploy ?? "—" },
    {
      caption: "ElevenLabs left",
      value:
        quota?.configured && typeof quota.remaining === "number"
          ? "~" + elMinutes(quota.remaining) + " min"
          : "—",
    },
  ];

  const rooms = SECTIONS.filter((s) => s.id !== "");

  return (
    <>
      <RoomHead
        title="Overview"
        blurb="What is running, what it is running on, and one button that checks all of it."
      />

      <Card title="At a glance" labelledBy="set-glance-h">
        <Tiles>
          {tiles.map((t) => (
            <Tile key={t.caption} caption={t.caption} value={t.value} />
          ))}
        </Tiles>
      </Card>

      <Card title="Deep check" labelledBy="set-check-h">
        <p className="set-note">
          Fifteen gates over the whole project, ending in a brief and a scorecard. The same check
          lives on the <Link href="/system" className="set-link">System map</Link>, next to the
          diagram of what it is checking.
        </p>
        {/* The deep check is still drawn in the previous palette and is
            mounted on /system as well, so it keeps its own ground rather than
            being half-converted here. See .set-legacy in settings.css. */}
        <div className="set-legacy">
          <DeepCheck compact />
        </div>
        <p className="set-legacy-tag">
          Drawn in the previous palette — this panel is shared with the System map and is rebuilt
          with it.
        </p>
      </Card>

      <Card title="Under the hood" labelledBy="set-hood-h">
        <Rows>
          <Row label="Version" value={"ATLAS v" + APP_VERSION + " — self-maintained"} />
          <Row label="Stack" value="Next.js · Vercel · Neon Postgres · Claude" />
          <Row label="Reflection" value="daily, 3:00 AM Central" />
          <Row label="Pulse (automations)" value="daily, ~6:00 AM Central" />
          <Row label="Scheduled job slots" value="2 of 2 used (Vercel Hobby)" tone="warn" />
        </Rows>
        <div className="set-actions">
          <a
            href="https://github.com/your-github/atlas"
            target="_blank"
            rel="noreferrer"
            className="set-link"
          >
            Source repository <IconArrowUpRight />
          </a>
        </div>
      </Card>

      <Card title="Every room" labelledBy="set-rooms-h">
        <p className="set-note">
          Each one is its own page, so it can be linked to and reloaded into, and only its own code
          is downloaded when you open it.
        </p>
        <div className="set-index">
          {rooms.map((s) => (
            <Link key={s.href} href={s.href}>
              <b>{s.label}</b>
              <span>{s.blurb}</span>
            </Link>
          ))}
        </div>
      </Card>
    </>
  );
}
