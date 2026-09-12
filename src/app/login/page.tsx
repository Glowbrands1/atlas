"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { OWNER_POSSESSIVE } from "@/lib/owner";

/**
 * The gate. s07: the Hub B login — a headline on the left, the passcode card
 * on the right, drawn from the token layer (styles/hub.css). Behaviour is
 * unchanged: POST /api/login, push to / on success, "Wrong passcode." on a
 * 401. The headline column hides below 900px and the card stands alone.
 */
export default function LoginPage() {
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode }),
      });
      if (res.ok) {
        router.push("/");
        router.refresh();
      } else {
        setError("Wrong passcode.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <section className="login-copy" aria-hidden="true">
        <span className="eyebrow band-eyebrow">
          <span className="band-dot" />
          Personal intelligence, defined by you
        </span>
        <div>
          <h1>
            Your day,
            <br />
            <em>
              already <span className="ice">thought through</span>.
            </em>
          </h1>
          <p>
            ATLAS runs your projects, your schedule, your memory and your council. Sign in and pick
            up where you left off.
          </p>
        </div>
        <p className="login-note">Autonomous Task &amp; Life Administration System</p>
      </section>

      <section className="login-panel">
        <form onSubmit={submit} className="login-card animate-in-slow">
          <div className="login-brand">
            <span className="shell-mark" data-live="true" aria-hidden="true" />
            <div>
              <b>A.T.L.A.S.</b>
              <small>Autonomous Task &amp; Life Administration System</small>
            </div>
          </div>
          <input
            type="password"
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            placeholder="Passcode"
            aria-label="Passcode"
            autoFocus
            className="login-input"
          />
          {error && <p className="login-error pop-in">{error}</p>}
          <button type="submit" disabled={busy || !passcode} className="login-enter">
            {busy ? "…" : "Enter"}
          </button>
          <p className="login-priv">Private — this is {OWNER_POSSESSIVE} space.</p>
        </form>
      </section>
    </main>
  );
}
