"use client";

import { useEffect, useState } from "react";
import { getJSON, sendJSON, timeAgo } from "@/components/ui";
import { Card, Pill, RoomHead } from "../parts";

/**
 * Devices — everything that is true only on the machine in front of you.
 *
 * Split out of the old "Device" tab, which also held the Google connections.
 * The distinction is not cosmetic: a Google account stays connected wherever
 * the Owner opens ATLAS, while a push subscription, an installed Home Screen app and
 * a running PC daemon are all facts about ONE machine. Mixing the two meant
 * a card that said "connected" sat next to a card that said "on" and the two
 * words meant different scopes.
 */

/**
 * Web Push wants the VAPID key as bytes; the server sends it base64url.
 *
 * The return type is INFERRED on purpose. Annotating it `Uint8Array` widens
 * the buffer parameter to ArrayBufferLike, which no longer satisfies
 * `applicationServerKey` — the inferred `Uint8Array<ArrayBuffer>` does.
 */
function urlB64ToUint8Array(s: string) {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const b64 = (s + pad).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

type PushState = "unsupported" | "no-keys" | "off" | "on" | "denied" | "busy";

/**
 * Every push state is a DIFFERENT sentence, and that is the whole design.
 * "Notifications are off" covers five unrelated situations — no service
 * worker, no VAPID keys on the server, permission denied by the browser, not
 * yet subscribed, and a check still in flight — and four of them need a
 * different action from the Owner. Collapsing them into one toggle is how a person
 * spends twenty minutes toggling something that was never going to work.
 */
const PUSH_COPY: Record<PushState, string> = {
  busy: "Checking this device…",
  unsupported:
    "Push is not available in this browser. On iPhone, install ATLAS to the Home Screen first, then enable from the installed app.",
  "no-keys":
    "Push is built and waiting on VAPID keys — add VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY in Vercel, then enable here.",
  denied:
    "Notifications are blocked for ATLAS in this browser. Allow them in browser settings, then try again.",
  off: "Let ATLAS reach this device — pulse digests and anything time-sensitive.",
  on: "This device receives ATLAS notifications.",
};

export default function DevicesView() {
  const [pushState, setPushState] = useState<PushState>("busy");
  const [pushMsg, setPushMsg] = useState("");

  useEffect(() => {
    (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
        setPushState("unsupported");
        return;
      }
      const info = await getJSON<{ configured: boolean }>("/api/push").catch(() => null);
      if (!info?.configured) {
        setPushState("no-keys");
        return;
      }
      if (Notification.permission === "denied") {
        setPushState("denied");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      setPushState(sub ? "on" : "off");
    })().catch(() => setPushState("unsupported"));
  }, []);

  async function enablePush() {
    setPushState("busy");
    try {
      const info = await getJSON<{ publicKey: string | null }>("/api/push");
      if (!info.publicKey) {
        setPushState("no-keys");
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        setPushState(perm === "denied" ? "denied" : "off");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlB64ToUint8Array(info.publicKey),
      });
      await sendJSON("/api/push", { subscription: sub.toJSON() });
      setPushState("on");
      setPushMsg("Notifications are on for this device.");
    } catch {
      setPushState("off");
      setPushMsg("Could not enable — try again.");
    }
  }

  async function disablePush() {
    setPushState("busy");
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await sendJSON("/api/push", { endpoint: sub.endpoint }, "DELETE");
        await sub.unsubscribe();
      }
      setPushState("off");
      setPushMsg("");
    } catch {
      // The unsubscribe failed, so the subscription is still live. Saying
      // "off" here would be a page reporting a state it did not reach.
      setPushState("on");
    }
  }

  async function testPush() {
    setPushMsg("Sending…");
    const res = await sendJSON("/api/push", { test: true });
    setPushMsg(res.ok ? "Test sent — check this device shortly." : "Test failed.");
  }

  return (
    <>
      <RoomHead
        title="Devices"
        blurb="Everything that is true only on the machine in front of you."
      />

      <Card title="Notifications" labelledBy="set-push-h">
        <p className="set-note">{PUSH_COPY[pushState]}</p>
        <div className="set-actions">
          {pushState === "off" && (
            <button type="button" className="set-btn" onClick={enablePush}>
              Enable on this device
            </button>
          )}
          {pushState === "on" && (
            <>
              <button type="button" className="set-btn set-btn--ghost" onClick={testPush}>
                Send a test
              </button>
              <button type="button" className="set-btn set-btn--ghost" onClick={disablePush}>
                Turn off
              </button>
            </>
          )}
          {pushMsg && (
            <span className="set-note" role="status">
              {pushMsg}
            </span>
          )}
        </div>
      </Card>

      <Card title="ATLAS on your iPhone" labelledBy="set-iphone-h">
        <ol className="set-steps">
          <li>
            Open this site in Safari, then Share, then <b>Add to Home Screen</b>. ATLAS installs as an
            app — full-screen, with her own icon.
          </li>
          <li>
            Shortcuts app, <b>+</b>, Add Action, <b>Open App</b>, pick <b>A.T.L.A.S.</b> Name the
            shortcut <b>Atlas</b>.
          </li>
          <li>
            From then on: <em>&ldquo;Hey Siri, Atlas&rdquo;</em> opens her instantly — then tap the
            orb and talk.
          </li>
        </ol>
      </Card>

      <Card title="Your PC" labelledBy="set-pc-h">
        <p className="set-note">
          The helper daemon gives ATLAS hands on your PC: read files, drive the browser, write to the
          Desktop.
        </p>
        <div className="set-actions">
          <PcStatus />
        </div>
        {/* A string expression, not JSX text: JSX collapses the newlines and
            indentation of a literal block, which is exactly what a <pre> is
            for preserving. This is a command they paste — it has to be
            byte-exact. */}
        <pre className="set-pre">
          {"cd $env:USERPROFILE\\Downloads; Expand-Archive -Path atlas-helper.zip -DestinationPath atlas-helper -Force; cd atlas-helper; .\\install.ps1"}
        </pre>
        <p className="set-fine">
          Windows PowerShell. If it refuses to run the script, the machine&rsquo;s execution policy
          is blocking it &mdash; <code>Set-ExecutionPolicy -Scope CurrentUser RemoteSigned</code>{" "}
          fixes that for your account only, no admin needed. Reading a Chrome or Edge tab needs the
          browser started once with remote debugging; install.ps1 explains it. A missing Node
          install is the most likely failure, and install.ps1 says so plainly.
        </p>
      </Card>
    </>
  );
}

/**
 * The PC helper, read from its HEARTBEAT rather than asserted.
 *
 * a.32 fixed the original, which claimed a state it could not know. Green
 * only while she has actually heard from the daemon inside two minutes;
 * anything staler says so rather than pretending, and "no secret on the
 * server" is a third state distinct from both.
 */
function PcStatus() {
  const [state, setState] = useState<{
    configured: boolean;
    lastSeenSecs: number | null;
    /*
     * The wall-clock moment of the last check-in, resolved WHEN THE ANSWER
     * ARRIVES rather than during render. The route reports an age in
     * seconds; turning that into a Date at render time reads the clock on
     * every pass, so the same response would render "40s ago" and then
     * "2m ago" without anything new being learned. Stamped once, here.
     */
    seenAt: Date | null;
  } | null>(null);

  useEffect(() => {
    let alive = true;
    getJSON<{ configured: boolean; lastSeenSecs: number | null }>("/api/pc")
      .then((r) => {
        if (!alive) return;
        setState({
          configured: r.configured,
          lastSeenSecs: r.lastSeenSecs,
          seenAt:
            r.lastSeenSecs === null ? null : new Date(Date.now() - r.lastSeenSecs * 1000),
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  if (!state) return <Pill>checking</Pill>;
  if (!state.configured) return <Pill tone="warn">no HELPER_SECRET on the server</Pill>;
  if (state.lastSeenSecs === null || !state.seenAt)
    return <Pill tone="warn">never checked in</Pill>;

  // Two minutes. The daemon beats more often than that, so anything older is
  // a daemon that has stopped, not one that is between beats.
  return state.lastSeenSecs < 120 ? (
    <Pill tone="ok">running — last checked in {timeAgo(state.seenAt)}</Pill>
  ) : (
    <Pill tone="warn">silent — last checked in {timeAgo(state.seenAt)}</Pill>
  );
}
