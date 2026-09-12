"use client";

import { useEffect, useState } from "react";
import { getJSON, sendJSON } from "@/components/ui";
import { Card, Pill, RoomHead } from "../parts";
import type { EnvEntry } from "../types";

interface AuthResult {
  status: string;
  findings: { text: string; evidence?: string }[];
  metrics: Record<string, unknown>;
}

interface SecurityEvent {
  id: string;
  kind: string;
  ip: string | null;
  detail: string | null;
  createdAt: string;
}

interface KnownDevice {
  id: string;
  label: string;
  lastIp: string | null;
  signIns: number;
  firstSeen: string;
  lastSeen: string;
}

// The intrusion log speaks in codes; the screen speaks in English.
const EVENT_LABEL: Record<string, string> = {
  "login-success": "New sign-in — you were alerted",
  "login-known-device": "Sign-in from a known device",
  "login-automation": "Automated sign-in (a script)",
  "login-probe": "Gate self-test",
  "login-failed": "Wrong passcode",
  "login-lockout": "Rate-limit tripped",
  unauthorized: "Blocked request",
};

// Which rows deserve the eye. The two quiet kinds get no tone on purpose:
// they are the routine ones, and colouring everything colours nothing.
const EVENT_TONE: Record<string, "ok" | "warn" | "danger" | "accent"> = {
  "login-success": "accent",
  "login-lockout": "warn",
  unauthorized: "warn",
};

/**
 * The fence — what stops someone else being ATLAS, and proof that it holds.
 *
 * THE SECRETS PANEL SHOWS NAMES AND NOTHING ELSE. Not a masked value, not a
 * prefix, not a length: a name and a boolean. A masked secret is still a
 * secret on a screen that gets screenshotted, and a length is a real hint to
 * anyone guessing. /api/system never reads a value, so this page could not
 * display one if it tried.
 *
 * The boundary test is the other half. A list of security claims is a list
 * of claims; the test sends unauthenticated requests at every sensitive
 * route and a forged cookie at the session check, then reports what actually
 * happened. A claim without that is a page reassuring the Owner about something
 * nobody measured.
 */
export default function SecurityView() {
  const [env, setEnv] = useState<EnvEntry[] | null>(null);
  const [auth, setAuth] = useState<AuthResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [events, setEvents] = useState<SecurityEvent[] | null>(null);
  const [devices, setDevices] = useState<KnownDevice[] | null>(null);
  const [forgetting, setForgetting] = useState<string | null>(null);

  function loadLog() {
    getJSON<{ events: SecurityEvent[]; devices: KnownDevice[] }>(
      "/api/security-events?limit=25"
    )
      .then((d) => {
        setEvents(d.events ?? []);
        setDevices(d.devices ?? []);
      })
      .catch(() => {
        setEvents([]);
        setDevices([]);
      });
  }

  useEffect(() => {
    getJSON<{ env: EnvEntry[] }>("/api/system")
      .then((d) => setEnv(d.env ?? []))
      .catch(() => setEnv([]));
    loadLog();
  }, []);

  async function forget(id?: string) {
    setForgetting(id ?? "all");
    try {
      await sendJSON("/api/security-events", { op: "forget", ...(id ? { id } : {}) });
      loadLog();
    } catch {
      /* the list simply does not change — no false confirmation */
    } finally {
      setForgetting(null);
    }
  }

  async function testBoundary() {
    setBusy(true);
    try {
      const r = await sendJSON("/api/checkup", { op: "run", step: "auth" });
      setAuth((await r.json()) as AuthResult);
    } catch {
      setAuth(null);
    } finally {
      setBusy(false);
    }
  }

  const passed = auth?.status === "pass";

  return (
    <>
      <RoomHead
        title="Security"
        blurb="What stops someone else being ATLAS, and a button that proves it rather than claiming it."
      />

      <Card
        title="The fence"
        labelledBy="set-fence-h"
        action={
          <button
            type="button"
            className="set-btn set-btn--ghost set-btn--small"
            onClick={testBoundary}
            disabled={busy}
          >
            {busy ? "Testing…" : "Test it now"}
          </button>
        }
      >
        <div className="set-list">
          <span>Single-user access with your passcode; sessions last 30 days.</span>
          <span>Rotating the passcode signs out every device instantly.</span>
          <span>All secrets live in server environment variables, never in code.</span>
          <span>
            Three machine callers — the scheduled jobs, the PC helper and the ElevenLabs bridge —
            each carry their own bearer secret, and none of them can use your session.
          </span>
          <span>
            ATLAS&apos;s self-edits require your explicit approval before touching production, and she
            cannot modify auth or bridge code at all.
          </span>
        </div>

        {auth && (
          <div className="set-item">
            <p className="set-status-line" data-tone={passed ? "ok" : "warn"}>
              {passed
                ? "Every sensitive route refused an unauthenticated caller, and a forged cookie was rejected."
                : "The boundary test found something."}
            </p>
            {auth.findings.map((f, i) => (
              <p key={i} className="set-status-line" data-tone="danger">
                {f.text} {f.evidence ? "— " + f.evidence : ""}
              </p>
            ))}
            <p className="set-fine">
              {String(auth.metrics.refused ?? "?")} of{" "}
              {String(auth.metrics.sensitiveChecked ?? "?")} routes refused · a forged cookie got{" "}
              {String(auth.metrics.forgedCookie ?? "?")}
            </p>
          </div>
        )}
      </Card>

      <Card
        title="Recent security events"
        labelledBy="set-events-h"
        action={
          <span className="set-fine">
            everything is logged · only the unusual reaches you
          </span>
        }
      >
        <div className="set-list">
          <span>
            <b>You are alerted for two things:</b> a sign-in from a device I do
            not recognise, and a wrong-passcode burst that trips the rate limit.
            Each sends a push, a text and an email at once.
          </span>
          <span>
            <b>You are not alerted for</b> a sign-in from a device you have used
            before, or one from a script holding the automation secret — that is
            Claude running a check after a deploy. Both are still recorded here.
          </span>
          <span>
            One exception outranks all of it: a correct passcode arriving just
            after real failed attempts always alerts, script or not, because
            that is what a break-in looks like.
          </span>
          <span>
            If a sign-in here was not you, rotate your passcode — it signs out
            every device instantly.
          </span>
        </div>
        {events === null ? (
          <p className="set-fine">Loading…</p>
        ) : events.length === 0 ? (
          <p className="set-empty">
            Nothing recorded yet. Sign-ins and failed attempts will appear here.
          </p>
        ) : (
          <div className="set-grid">
            {events.map((e) => (
              <div key={e.id} className="set-item">
                <div className="set-item-head">
                  <span className="set-item-title">
                    <b>{EVENT_LABEL[e.kind] ?? e.kind}</b>
                    <span className="set-truncate set-mono">
                      {e.ip ?? "unknown"}
                    </span>
                  </span>
                  <Pill tone={EVENT_TONE[e.kind]}>
                    {new Date(e.createdAt).toLocaleString()}
                  </Pill>
                </div>
                {e.detail && (
                  <div className="set-item-meta">
                    <span className="set-truncate">{e.detail}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card
        title="Devices I recognise"
        labelledBy="set-devices-h"
        action={
          devices && devices.length > 0 ? (
            <button
              type="button"
              className="set-btn set-btn--ghost set-btn--small"
              onClick={() => forget()}
              disabled={forgetting !== null}
            >
              {forgetting === "all" ? "Forgetting…" : "Forget all"}
            </button>
          ) : undefined
        }
      >
        <div className="set-list">
          <span>
            A device lands here the first time it signs in — the sign-in that
            alerted you. After that it signs in quietly. Forgetting one costs a
            single notification the next time it is used, never access, so press
            it whenever a row looks unfamiliar.
          </span>
        </div>
        {devices === null ? (
          <p className="set-fine">Loading…</p>
        ) : devices.length === 0 ? (
          <p className="set-empty">
            No devices recognised yet. The next browser you sign in with will
            alert you once, then appear here.
          </p>
        ) : (
          <div className="set-grid">
            {devices.map((d) => (
              <div key={d.id} className="set-item">
                <div className="set-item-head">
                  <span className="set-item-title">
                    <b>{d.label || "an unnamed client"}</b>
                    <span className="set-truncate set-mono">
                      {d.lastIp ?? "unknown address"}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="set-btn set-btn--ghost set-btn--small"
                    onClick={() => forget(d.id)}
                    disabled={forgetting !== null}
                  >
                    {forgetting === d.id ? "Forgetting…" : "Forget"}
                  </button>
                </div>
                <div className="set-item-meta">
                  <span>
                    {d.signIns} sign-in{d.signIns === 1 ? "" : "s"}
                  </span>
                  <span>last used {new Date(d.lastSeen).toLocaleString()}</span>
                  <span>first seen {new Date(d.firstSeen).toLocaleDateString()}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card
        title="Secrets in place"
        labelledBy="set-secrets-h"
        action={<span className="set-fine">names only — no value is ever read</span>}
      >
        <div className="set-grid">
          {(env ?? []).map((e) => (
            <div key={e.key} className="set-item">
              <div className="set-item-head">
                <span className="set-item-title">
                  <b className="set-mono">{e.key}</b>
                  <span className="set-truncate">{e.what}</span>
                </span>
                {/* Three states, three words. "not set" for something
                    optional and "MISSING" for something critical are not the
                    same fact, and one grey pill for both hides an outage. */}
                <Pill tone={e.present ? "ok" : e.critical ? "warn" : undefined}>
                  {e.present ? "set" : e.critical ? "MISSING" : "not set"}
                </Pill>
              </div>
            </div>
          ))}
        </div>
        {env !== null && env.length === 0 && (
          <p className="set-empty">Could not read the environment inventory.</p>
        )}
      </Card>
    </>
  );
}
