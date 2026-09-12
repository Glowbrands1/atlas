"use client";

import { useCallback, useEffect, useState } from "react";
import { IconRefresh } from "@/components/icons";
import { getJSON, sendJSON } from "@/components/ui";
import { Card, Pill, RoomHead, cx } from "../parts";
import type { GoogleAccount } from "../types";
import { PERSONAL_EMAIL, WORK_EMAIL } from "@/lib/accounts";

/**
 * Integrations — accounts ATLAS connects to on the Owner's behalf.
 *
 * Split out of the old "Device" tab, which mixed two unrelated jobs:
 * connecting an ACCOUNT (a thing that is true everywhere, forever, until
 * revoked) and setting up a DEVICE (a thing that is true only on the machine
 * in front of you). They have different scopes and different failure modes,
 * so they are different rooms.
 *
 * The two targets are HINTS, not credentials — the email addresses the OAuth
 * flow is pre-filled with. No token, secret or refresh key is read, stored or
 * displayed anywhere in this room; the connect link hands off to
 * /api/google/auth and the server holds everything.
 *
 * A connected account is matched by its LABEL, never by its address. Matching
 * on the address is what the kit did, and it meant that connecting any real
 * account left the tile reading "Connect" forever, because no real address
 * equals `owner.personal@example.com`. The hint is a convenience; the label
 * is the identity.
 */

const GOOGLE_TARGETS = [
  { hint: PERSONAL_EMAIL, label: "Personal", key: "personal" },
  { hint: WORK_EMAIL, label: "Work", key: "work" },
] as const;

export default function IntegrationsView() {
  const [google, setGoogle] = useState<GoogleAccount[] | null>(null);
  const [syncing, setSyncing] = useState(false);

  const loadGoogle = useCallback(() => {
    getJSON<{ accounts: GoogleAccount[] }>("/api/google/accounts")
      .then((d) => setGoogle(d.accounts))
      .catch(() => {});
  }, []);

  useEffect(loadGoogle, [loadGoogle]);

  async function syncNow() {
    setSyncing(true);
    try {
      await sendJSON("/api/google/accounts", { action: "sync" });
      loadGoogle();
    } finally {
      setSyncing(false);
    }
  }

  return (
    <>
      <RoomHead
        title="Integrations"
        blurb="Accounts ATLAS is connected to. One connection per account, and the server holds every key."
      />

      <Card
        title="Google accounts"
        labelledBy="set-google-h"
        action={
          google && google.length > 0 ? (
            <button
              type="button"
              className="set-btn set-btn--quiet"
              onClick={syncNow}
              disabled={syncing}
            >
              {/* The icon spins while a sync is in flight; the label says so
                  as well, because a spinner alone is not a status. */}
              <IconRefresh className={cx(syncing && "animate-spin")} />
              {syncing ? "Syncing…" : "Sync now"}
            </button>
          ) : undefined
        }
      >
        <p className="set-note">
          One connection per account unlocks <em>all</em> its calendars (family and shared ones
          included) and lets ATLAS send email and texts through Gmail — no app passwords needed.
        </p>

        <div className="set-grid">
          {GOOGLE_TARGETS.map((t) => {
            const acct = google?.find((a) => a.label === t.key);
            const connected = acct?.status === "connected";
            return (
              <div key={t.key} className="set-item">
                <div className="set-item-head">
                  <span className="set-item-title">
                    <b>{t.label}</b>
                    {/* Once connected, show the address Google actually
                        returned rather than the hint we guessed with. */}
                    <span className="set-truncate">{acct?.email ?? t.hint}</span>
                  </span>
                  {acct ? (
                    <Pill tone={connected ? "ok" : "warn"}>
                      {connected ? "connected" : "needs re-auth"}
                    </Pill>
                  ) : (
                    <a
                      href={"/api/google/auth?hint=" + encodeURIComponent(t.hint)}
                      className="set-btn set-btn--small"
                    >
                      Connect
                    </a>
                  )}
                </div>
                {acct && (
                  <p className="set-fine">
                    {acct.lastSyncedAt
                      ? acct.lastEventCount +
                        " events · synced " +
                        new Date(acct.lastSyncedAt).toLocaleString()
                      : "first sync pending"}
                    {!connected && (
                      <>
                        {" · "}
                        <a
                          href={"/api/google/auth?hint=" + encodeURIComponent(t.hint)}
                          className="set-link"
                        >
                          reconnect
                        </a>
                      </>
                    )}
                  </p>
                )}
              </div>
            );
          })}
        </div>

        <p className="set-fine">
          Nothing on this page reads a token. Connecting hands off to Google and the credential
          stays on the server.
        </p>
      </Card>
    </>
  );
}
