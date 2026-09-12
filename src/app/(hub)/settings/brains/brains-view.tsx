"use client";

import { useEffect, useState } from "react";
import { IconArrowUpRight } from "@/components/icons";
import { getJSON, sendJSON } from "@/components/ui";
import { MONEY_ROWS, mergeSaved, type MoneyRow } from "@/lib/subscriptions";
import { SEATS, type SeatSpec } from "@/lib/seats";
import { TOKEN_PRICES, priceLine } from "@/lib/pricing";
import type { Status } from "@/lib/types";
import { Card, Pill, RoomHead } from "../parts";

/**
 * Every model that can answer, what it is for, where its balance lives - and,
 * a.114, how to turn on the ones that are off.
 *
 * The whole room exists because of one distinction: A KEY BEING PRESENT IS
 * NOT THE SAME AS THE ACCOUNT WORKING. /api/status reports the first — it
 * checks whether an environment variable is set. Only the ping reports the
 * second, by sending one real request and printing what came back. The two
 * are rendered as separate signals, never merged into a single green dot,
 * because merging them is how a page reports "online" for an account whose
 * card expired.
 *
 * a.114: the list of brains is no longer written here. It is src/lib/seats.ts,
 * the same roster providers.ts builds the adapters from, so a seat cannot
 * exist in the council and be missing from this page. Each seat without a key
 * shows the three steps that turn it on, and says up front whether that costs
 * money.
 */

const STUB = {
  id: "stub",
  label: "Stub fallback",
  brings: "Keyless last resort so ATLAS still answers when everything else is down.",
};

function costWord(s: SeatSpec): string {
  switch (s.cost) {
    case "free tier":
      return "free tier";
    case "free credits":
      return "free credits";
    case "prepaid":
      return "prepaid credits";
    default:
      return "pay as you go";
  }
}

export default function BrainsView() {
  const [status, setStatus] = useState<Status | null>(null);
  const [pings, setPings] = useState<Record<string, string> | null>(null);
  const [testing, setTesting] = useState(false);
  const [subs, setSubs] = useState<MoneyRow[]>(MONEY_ROWS);

  useEffect(() => {
    getJSON<Status>("/api/status").then(setStatus).catch(() => {});
    getJSON<{ values: { subscriptions?: Partial<MoneyRow>[] } }>("/api/settings")
      .then((d) => {
        // MERGE, never replace: a saved copy used to shadow the defaults
        // outright, so a service added later never appeared and a corrected
        // figure never reached them. Their edits still win per row.
        setSubs(mergeSaved(MONEY_ROWS, d.values?.subscriptions));
      })
      .catch(() => {});
  }, []);

  async function testAll() {
    setTesting(true);
    setPings(null);
    try {
      const r = await sendJSON("/api/checkup", { op: "run", step: "providers" });
      const d = (await r.json()) as { metrics?: { providers?: Record<string, unknown> } };
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(d.metrics?.providers ?? {})) {
        if (typeof v === "string") out[k] = v;
        else if (v && typeof v === "object") {
          const o = v as { ms?: number; model?: string; error?: string };
          out[k] = o.error ? "error: " + o.error : o.ms + "ms · " + (o.model ?? "");
        }
      }
      setPings(out);
    } catch {
      setPings({});
    } finally {
      setTesting(false);
    }
  }

  const keyed = (id: string) =>
    Boolean((status?.providers ?? []).find((s) => s.id === id)?.available);
  const seats = SEATS.filter((s) => s.council);
  const seated = seats.filter((s) => keyed(s.id)).length;
  const offSeats = seats.filter((s) => !keyed(s.id));
  const freeOff = offSeats.filter((s) => s.cost === "free tier" || s.cost === "free credits").length;

  return (
    <>
      <RoomHead
        title="Brains"
        blurb="Every model that can answer, what it is for, whether it actually replies — and how to turn on the ones that are off."
      />

      <Card
        title="Every brain"
        labelledBy="set-brains-h"
        action={
          <button
            type="button"
            className="set-btn set-btn--ghost set-btn--small"
            onClick={testAll}
            disabled={testing}
          >
            {testing ? "Pinging…" : "Ping them all"}
          </button>
        }
      >
        <p className="set-note">
          A key being present is not the same as the account working. The ping sends one real
          request to each and reports what came back.
        </p>
        {status && (
          <p className="set-note">
            The council seats every brain with a key: <b>{seated}</b> of {seats.length} seated
            now.
            {offSeats.length > 0 && (
              <>
                {" "}
                {offSeats.length} {offSeats.length === 1 ? "is" : "are"} off
                {freeOff > 0 ? ` — ${freeOff} of those cost nothing to turn on` : ""}. Each one
                below says how.
              </>
            )}
          </p>
        )}

        <div className="set-items">
          {SEATS.map((s) => {
            const on = keyed(s.id);
            const sub = subs.find((x) => x.id === s.id);
            const ping = pings?.[s.id];
            const failed = Boolean(ping?.startsWith("error"));
            const price = TOKEN_PRICES[s.id];
            return (
              <div key={s.id} className="set-item">
                <div className="set-item-head">
                  <span className="set-item-title">
                    <b>{s.label}</b>
                    <span>{s.brings}</span>
                  </span>
                  <Pill tone={on ? "ok" : undefined}>{on ? "key present" : "no key"}</Pill>
                </div>
                <div className="set-item-meta">
                  {ping && (
                    // The ping result already reads "error: …" or "412ms ·
                    // model" — the tone is the second signal, never the only
                    // one.
                    <span className="set-value" data-tone={failed ? "danger" : "ok"}>
                      {ping}
                    </span>
                  )}
                  <span>
                    {on ? "model " : "would run "}
                    <code>{s.defaultModel}</code>
                    {" (default; "}
                    <code>{s.modelEnv}</code>
                    {" changes it)"}
                  </span>
                  {price && <span>{priceLine(price)}</span>}
                  {sub && (
                    <span>
                      {sub.plan}
                      {sub.price
                        ? " · " + sub.price + " a " + sub.cycle
                        : sub.cycle === "metered"
                          ? " · metered"
                          : " · free"}
                    </span>
                  )}
                  {s.console && (
                    <a href={s.console} target="_blank" rel="noreferrer" className="set-link">
                      usage and balance <IconArrowUpRight />
                    </a>
                  )}
                </div>
                {!on && (
                  <div className="set-item-meta" data-setup={s.id}>
                    <span>
                      <b>Turn it on ({costWord(s)}).</b> {s.costNote}
                    </span>
                    <span>
                      1. Create a key:{" "}
                      <a href={s.getKey} target="_blank" rel="noreferrer" className="set-link">
                        {s.getKey.replace(/^https?:\/\//, "")} <IconArrowUpRight />
                      </a>
                    </span>
                    <span>
                      2. From the ATLAS folder, one command:{" "}
                      <code>.\scripts\add-seat-key.ps1 -Seat {s.id}</code> — it asks for the key,
                      saves it locally, and with a Vercel token puts it live and redeploys.
                    </span>
                    <span>3. Come back here and press “Ping them all”.</span>
                  </div>
                )}
              </div>
            );
          })}

          <div key={STUB.id} className="set-item">
            <div className="set-item-head">
              <span className="set-item-title">
                <b>{STUB.label}</b>
                <span>{STUB.brings}</span>
              </span>
              <Pill tone="ok">always on</Pill>
            </div>
          </div>
        </div>

        <p className="set-fine">
          None of these providers exposes a remaining balance to an API key, so the numbers that
          matter to your wallet live in their own consoles, linked above. What ATLAS can prove is
          whether each one answers and how fast. The council seats every brain with a key; set{" "}
          <code>COUNCIL_SEATS</code> (comma-separated ids) to choose who sits. Claude always
          chairs and is never a seat.
        </p>
      </Card>
    </>
  );
}
