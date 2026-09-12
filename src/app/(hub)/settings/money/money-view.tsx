"use client";

import { useEffect, useState } from "react";
import { getJSON, sendJSON } from "@/components/ui";
import { CHECKED_ON, RECHECKED, priceLine } from "@/lib/pricing";
import {
  MONEY_ROWS,
  mergeSaved,
  monthlyTotal,
  priceAgeDays,
  priceFor,
  pricesAreStale,
  type MoneyRow,
} from "@/lib/subscriptions";
import { elMinutes } from "@/lib/voicecost";
import { Card, Meter, RoomHead } from "../parts";
import type { Quota } from "../types";

/**
 * What ATLAS costs.
 *
 * THE HONESTY RULE THIS ROOM IS BUILT ON: a figure is either measured or it
 * is the Owner's, and the two are never printed alike. The ElevenLabs balance is
 * read live and says so. Every subscription price is a number they typed and
 * says so. Per-token rates come straight from src/lib/pricing.ts — never
 * retyped here — with the date they were read off the vendor's page and a
 * nudge once that is old enough to stop trusting.
 */

/** Rates by use, read straight from the price table so they cannot drift. */
function MeteredRates() {
  const metered = MONEY_ROWS.filter((r) => r.kind === "metered");
  return (
    <div className="set-item">
      <span className="set-item-title">
        <b>Rates by use</b>
      </span>
      <div className="set-rows">
        {metered.map((r) => (
          <div key={r.id} className="set-row">
            <span className="set-label">{r.service}</span>
            <span className="set-value set-mono-inline">{priceLine(priceFor(r))}</span>
          </div>
        ))}
      </div>
      <p className="set-fine">
        None of these are free tiers. ATLAS cannot read your balance at any of them, so these are
        rates, not bills.
      </p>
    </div>
  );
}

/**
 * When the token prices were last read off each vendor's own page.
 *
 * The age is computed in an effect rather than during render on purpose:
 * Date.now() on the server and Date.now() in the browser are different
 * numbers, and a value derived from them mismatches at hydration.
 */
function PriceStamp() {
  const [ageDays, setAgeDays] = useState<number | null>(null);
  const [stale, setStale] = useState(false);

  useEffect(() => {
    const now = Date.now();
    setAgeDays(priceAgeDays(now));
    setStale(pricesAreStale(now));
  }, []);

  const rechecked = Object.keys(RECHECKED).length;
  return (
    <p className="set-note">
      Per-token prices were read from each vendor on {CHECKED_ON}
      {rechecked > 0 ? " (" + rechecked + " re-checked since)" : ""}
      {ageDays === null ? "." : ", " + ageDays + (ageDays === 1 ? " day" : " days") + " ago."}
      {stale && (
        <span className="set-status-line" data-tone="warn">
          Worth a re-check — vendors move prices without telling anyone.
        </span>
      )}
    </p>
  );
}

const EDITABLE: [keyof MoneyRow, string][] = [
  ["service", "Service"],
  ["plan", "Plan"],
  ["cycle", "Cycle"],
  ["renews", "Renews"],
];

export default function MoneyView() {
  const [subs, setSubs] = useState<MoneyRow[]>(MONEY_ROWS);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    getJSON<{ values: { subscriptions?: Partial<MoneyRow>[] } }>("/api/settings")
      .then((d) => setSubs(mergeSaved(MONEY_ROWS, d.values?.subscriptions)))
      .catch(() => {});
    getJSON<Quota>("/api/agents/token").then(setQuota).catch(() => {});
  }, []);

  async function save(next: MoneyRow[]) {
    setSubs(next);
    const r = await sendJSON("/api/settings", { set: { subscriptions: next } }, "PATCH");
    setSaved(r.ok ? "Saved" : "Could not save");
    // Long enough to read, short enough not to become furniture.
    setTimeout(() => setSaved(null), 2500);
  }

  function edit(i: number, patch: Partial<MoneyRow>) {
    const next = [...subs];
    next[i] = { ...next[i], ...patch };
    setSubs(next);
  }

  const monthly = monthlyTotal(subs);
  const remaining = quota?.remaining ?? 0;
  const limit = Math.max(1, quota?.limit ?? 1);

  return (
    <>
      <RoomHead
        title="Money"
        blurb="Fixed commitments, metered rates, and which of these figures ATLAS can actually prove."
      />

      <Card
        title="What ATLAS costs"
        labelledBy="set-cost-h"
        action={
          <button
            type="button"
            className="set-btn set-btn--ghost set-btn--small"
            onClick={() => setEditing((e) => !e)}
          >
            {editing ? "Done" : "Edit"}
          </button>
        }
      >
        <p className="set-note">
          Fixed monthly commitments add up to <b>{monthly} dollars a month</b>. Everything marked
          metered is billed by use in the provider&apos;s own console — ATLAS cannot read those
          balances, so whatever you type here is your figure, not a measured one.
        </p>

        <PriceStamp />

        <div className="set-items">
          <MeteredRates />

          {subs.map((s, i) => (
            <div key={s.id} className="set-item">
              {editing ? (
                <div className="set-fields">
                  {EDITABLE.map(([k, label]) => (
                    <label key={String(k)} className="set-field">
                      <span>{label}</span>
                      <input
                        className="set-input set-input--small"
                        value={String(s[k] ?? "")}
                        onChange={(e) => edit(i, { [k]: e.target.value } as Partial<MoneyRow>)}
                      />
                    </label>
                  ))}
                  <label className="set-field">
                    <span>Price per month</span>
                    <input
                      className="set-input set-input--small"
                      type="number"
                      value={s.price ?? ""}
                      onChange={(e) =>
                        edit(i, { price: e.target.value === "" ? null : Number(e.target.value) })
                      }
                    />
                  </label>
                  <label className="set-field set-field--wide">
                    <span>What it gets you</span>
                    <input
                      className="set-input set-input--small"
                      value={s.gets}
                      onChange={(e) => edit(i, { gets: e.target.value })}
                    />
                  </label>
                </div>
              ) : (
                <>
                  <div className="set-item-head">
                    <span className="set-item-title">
                      <b>
                        {s.service} <span>· {s.plan}</span>
                      </b>
                      <span>{s.gets}</span>
                    </span>
                    <span className="set-item-amount">
                      {s.price === null
                        ? "metered"
                        : s.price === 0
                          ? "free"
                          : s.price + " a " + s.cycle}
                    </span>
                  </div>
                  {s.renews && <p className="set-fine">renews {s.renews}</p>}
                  {s.id === "elevenlabs" && quota?.configured && (
                    <>
                      <Meter
                        slim
                        fraction={remaining / limit}
                        label={`${Math.round((remaining / limit) * 100)}% of the ElevenLabs allowance remains`}
                      />
                      <p className="set-fine">
                        live: about {elMinutes(remaining)} of {elMinutes(quota.limit ?? 0)} minutes
                        left
                        {quota.resetsAt
                          ? ", resets " + new Date(quota.resetsAt).toLocaleDateString()
                          : ""}
                      </p>
                    </>
                  )}
                </>
              )}
            </div>
          ))}
        </div>

        {editing && (
          <div className="set-actions">
            <button type="button" className="set-btn" onClick={() => save(subs)}>
              Save
            </button>
            <button
              type="button"
              className="set-btn set-btn--ghost"
              onClick={() =>
                setSubs([
                  ...subs,
                  {
                    id: "custom" + Date.now(),
                    kind: "subscription",
                    service: "New service",
                    plan: "",
                    price: 0,
                    cycle: "month",
                    renews: "",
                    gets: "",
                  },
                ])
              }
            >
              Add a row
            </button>
            {saved && (
              <span className="set-note" role="status">
                {saved}
              </span>
            )}
          </div>
        )}
      </Card>
    </>
  );
}
