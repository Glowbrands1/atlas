"use client";

import { useCallback, useEffect, useState } from "react";
import { getJSON, sendJSON } from "@/components/ui";
import { RoomHead } from "../parts";
import type { ElConfig, Quota, VoiceEvent } from "../types";
import EngineCard from "./engine-card";
import AccountCard from "./account-card";
import MakeupCard from "./makeup-card";
import LabCard from "./lab-card";
import CallsCard from "./calls-card";

/**
 * The Voice room.
 *
 * This is the largest room by a distance, so it is the one that most needed
 * splitting: five cards, five files, one owner. The owner holds only what
 * more than one card reads — the live agent configuration, the credit
 * balance, and whether diagnostics are on — and each card owns its own
 * state. That boundary is what makes the lab testable: LabCard takes the
 * configuration as a prop and its writer as a prop, so "what does a refused
 * write look like" is a stub, not an intercepted global fetch.
 *
 * `reload` is passed down rather than each card refetching, because applying
 * a change in the lab must be visible in "what her voice is made of"
 * immediately. Two cards refetching independently is how the two of them end
 * up describing different agents.
 */
export default function VoiceView() {
  const [cfg, setCfg] = useState<ElConfig | null>(null);
  const [cfgFailed, setCfgFailed] = useState(false);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [voiceName, setVoiceName] = useState<string | null>(null);
  const [events, setEvents] = useState<VoiceEvent[] | null>(null);
  // Diagnostics are OFF by default and stored per device. The numbers behind
  // them are for whoever is debugging the voice path, not for the person
  // having a conversation.
  const [diag, setDiag] = useState(false);

  const reload = useCallback(() => {
    getJSON<Quota>("/api/agents/token").then(setQuota).catch(() => {});
    getJSON<{ detail?: { el?: ElConfig | null } }>("/api/system")
      .then((d) => {
        setCfg(d.detail?.el ?? null);
        setCfgFailed(false);
      })
      .catch(() => setCfgFailed(true));
    sendJSON("/api/agents/setup", { op: "voice" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { voice?: { name?: string } } | null) => setVoiceName(d?.voice?.name ?? null))
      .catch(() => {});
    getJSON<{ events: VoiceEvent[] }>("/api/voicelog")
      .then((d) => setEvents(d.events ?? []))
      .catch(() => setEvents([]));
  }, []);

  useEffect(() => {
    try {
      setDiag(window.localStorage.getItem("atlas-voice-diag") === "1");
    } catch {
      // private mode — diagnostics stay off, which is the default anyway
    }
    reload();
  }, [reload]);

  function changeDiag(next: boolean) {
    setDiag(next);
    try {
      window.localStorage.setItem("atlas-voice-diag", next ? "1" : "0");
    } catch {
      // the choice just will not persist on this device
    }
  }

  return (
    <>
      <RoomHead
        title="Voice"
        blurb="Which engine speaks, what her voice is made of, and the lab that changes it."
      />
      <EngineCard diag={diag} onDiagChange={changeDiag} />
      <AccountCard quota={quota} onRefresh={reload} />
      <MakeupCard cfg={cfg} failed={cfgFailed} voiceName={voiceName} />
      <LabCard cfg={cfg} onApplied={reload} />
      <CallsCard diag={diag} events={events} />
    </>
  );
}
