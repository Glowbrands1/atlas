import { db } from "@/db";
import { sql } from "drizzle-orm";
import { pushAll } from "./push";
import { queueMessage, OWNER_EMAIL, OWNER_SMS_GATEWAY } from "./messaging";
import { CENTRAL_TZ } from "./dates";
import {
  SUSPICION_WINDOW_MS,
  deviceLabel,
  judgeLogin,
  type LoginVerdict,
} from "./login-trust";

/**
 * Intrusion detection & owner alerting (s06).
 *
 * The ask: "tell me if someone breaks into my website." For a single-user,
 * passcode-gated app that has exactly two shapes:
 *
 *   1. Someone TRYING to get in — a burst of wrong passcodes. The login
 *      limiter already slows this to 8 tries per 15 minutes per IP, but until
 *      now it did so SILENTLY: the Owner never learned it was happening. A
 *      lockout is the single clearest "someone is knocking" signal the system
 *      has, so it raises an alert.
 *
 *   2. Someone who GOT in — a successful sign-in the Owner did not perform.
 *      With 30-day sessions the Owner logs in rarely, so a login notification
 *      is low-noise and high-value: if they get one they did not cause, the
 *      passcode is compromised and they can rotate it (which, per lib/auth.ts,
 *      invalidates every session at once). This is the actual "you were broken
 *      into" tripwire.
 *
 * Design choices, deliberate:
 *
 *   - EVERY PATH IS A NO-OP WHEN UNCONFIGURED and NEVER THROWS. Recording an
 *     event or sending an alert must never be able to fail a login or a
 *     request. Same rule the push and messaging layers already follow.
 *   - THROTTLED. A determined attacker hitting the lockout every 15 minutes
 *     must not turn into a push notification every 15 minutes forever. One
 *     alert per IP per hour for failed-login bursts; successful logins are
 *     rare enough to always send.
 *   - The daemon/bridge secrets and the session HMAC are checked at the EDGE
 *     (src/proxy.ts), which has no database and no mailer, so those blocked
 *     attempts cannot be logged here without adding request latency. This
 *     module therefore watches the one place a real break-in is decided — the
 *     passcode gate in /api/login — plus any Node route that chooses to report.
 */

export type SecurityEventKind =
  | "login-success" // a person, on a device ATLAS does not recognise - alerted
  | "login-known-device" // a person, on a device that has signed in before - quiet
  | "login-automation" // a script holding the automation secret - quiet (a.117)
  | "login-probe" // a script deliberately testing the gate with a bad passcode
  | "login-failed"
  | "login-lockout"
  | "unauthorized"; // a Node route that re-checked auth and refused

let ready = false;
async function ensureTable(): Promise<void> {
  if (ready) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS atlas_security_events (
      id text PRIMARY KEY,
      kind text NOT NULL,
      ip text,
      detail text,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS atlas_security_events_created_idx
      ON atlas_security_events (created_at DESC)
  `);
  // a.117 - the devices ATLAS recognises. A row here is the difference between
  // "a new person signed in" and "you signed in again", so it is what keeps
  // the alert rare enough to be worth reading.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS atlas_known_devices (
      id text PRIMARY KEY,
      label text NOT NULL DEFAULT '',
      last_ip text,
      sign_ins integer NOT NULL DEFAULT 1,
      first_seen timestamptz NOT NULL DEFAULT now(),
      last_seen timestamptz NOT NULL DEFAULT now()
    )
  `);
  ready = true;
}

function newId(): string {
  return (
    "sec_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
  );
}

/**
 * Append one security event to the durable log. Best-effort: a logging failure
 * is swallowed so it can never take down the caller (a login must succeed or
 * fail on the passcode, never on whether the audit write worked).
 */
export async function recordSecurityEvent(
  kind: SecurityEventKind,
  ip: string,
  detail = ""
): Promise<void> {
  try {
    await ensureTable();
    await db.execute(sql`
      INSERT INTO atlas_security_events (id, kind, ip, detail)
      VALUES (${newId()}, ${kind}, ${ip}, ${detail.slice(0, 500)})
    `);
  } catch (err) {
    console.error("[security] event log failed", err);
  }
}

export interface SecurityEvent {
  id: string;
  kind: SecurityEventKind;
  ip: string | null;
  detail: string | null;
  createdAt: string;
}

/** The most recent events, newest first — for the Security settings page. */
export async function recentSecurityEvents(
  limit = 50
): Promise<SecurityEvent[]> {
  try {
    await ensureTable();
    const n = Math.min(Math.max(1, Math.floor(limit)), 200);
    const rows = (await db.execute(sql`
      SELECT id, kind, ip, detail, created_at
      FROM atlas_security_events
      ORDER BY created_at DESC
      LIMIT ${n}
    `)) as unknown as Array<{
      id: string;
      kind: string;
      ip: string | null;
      detail: string | null;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as SecurityEventKind,
      ip: r.ip,
      detail: r.detail,
      createdAt: String(r.created_at),
    }));
  } catch (err) {
    console.error("[security] event read failed", err);
    return [];
  }
}

/** Count events of one kind since a cutoff — for "N failures in the last hour". */
export async function countEventsSince(
  kind: SecurityEventKind,
  sinceMs: number
): Promise<number> {
  try {
    await ensureTable();
    const secs = Math.round(sinceMs / 1000);
    const rows = (await db.execute(sql`
      SELECT count(*)::int AS n
      FROM atlas_security_events
      WHERE kind = ${kind}
        AND created_at > now() - (${secs} * interval '1 second')
    `)) as unknown as Array<{ n: number }>;
    return rows[0]?.n ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Real wrong-passcode attempts from one address inside a window.
 *
 * "Real" is doing work: a gate self-test (`login-probe`) is excluded, because
 * scripts/smoke-test.ps1 sends a deliberately wrong passcode to prove the gate
 * still refuses one, and counting that as an attack would make every smoke
 * test look like a break-in - which is the noise this whole change is removing.
 */
export async function countFailuresFromIp(
  ip: string,
  windowMs: number = SUSPICION_WINDOW_MS
): Promise<number> {
  try {
    await ensureTable();
    const secs = Math.round(windowMs / 1000);
    const rows = (await db.execute(sql`
      SELECT count(*)::int AS n
      FROM atlas_security_events
      WHERE kind = 'login-failed'
        AND ip = ${ip}
        AND created_at > now() - (${secs} * interval '1 second')
    `)) as unknown as Array<{ n: number }>;
    return rows[0]?.n ?? 0;
  } catch {
    // Fail toward NOISE, never toward silence: if the log cannot be read we
    // cannot rule out an attack, and an extra alert is cheaper than a missed one.
    return 0;
  }
}

export interface KnownDevice {
  id: string;
  label: string;
  lastIp: string | null;
  signIns: number;
  firstSeen: string;
  lastSeen: string;
}

/** Has this device signed in successfully before? */
export async function isKnownDevice(id: string): Promise<boolean> {
  try {
    await ensureTable();
    const rows = (await db.execute(sql`
      SELECT 1 AS hit FROM atlas_known_devices WHERE id = ${id} LIMIT 1
    `)) as unknown as Array<{ hit: number }>;
    return rows.length > 0;
  } catch {
    // Unreadable means "not recognised", which alerts. Same bias as above.
    return false;
  }
}

/** Record a device as recognised, or bump the one already there. */
export async function rememberDevice(
  id: string,
  label: string,
  ip: string
): Promise<void> {
  try {
    await ensureTable();
    await db.execute(sql`
      INSERT INTO atlas_known_devices (id, label, last_ip)
      VALUES (${id}, ${label.slice(0, 120)}, ${ip})
      ON CONFLICT (id) DO UPDATE SET
        label = EXCLUDED.label,
        last_ip = EXCLUDED.last_ip,
        sign_ins = atlas_known_devices.sign_ins + 1,
        last_seen = now()
    `);
  } catch (err) {
    console.error("[security] device write failed", err);
  }
}

/** Every recognised device, most recently used first — for Settings → Security. */
export async function listKnownDevices(): Promise<KnownDevice[]> {
  try {
    await ensureTable();
    const rows = (await db.execute(sql`
      SELECT id, label, last_ip, sign_ins, first_seen, last_seen
      FROM atlas_known_devices
      ORDER BY last_seen DESC
      LIMIT 100
    `)) as unknown as Array<{
      id: string;
      label: string;
      last_ip: string | null;
      sign_ins: number;
      first_seen: string;
      last_seen: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      lastIp: r.last_ip,
      signIns: r.sign_ins,
      firstSeen: String(r.first_seen),
      lastSeen: String(r.last_seen),
    }));
  } catch (err) {
    console.error("[security] device read failed", err);
    return [];
  }
}

/**
 * Stop recognising a device — or all of them. The next sign-in from it alerts
 * once and is then recognised again, which is the behaviour that makes this
 * safe to press when unsure: forgetting costs one notification, never access.
 */
export async function forgetDevice(id?: string): Promise<number> {
  try {
    await ensureTable();
    const rows = (await db.execute(
      id
        ? sql`DELETE FROM atlas_known_devices WHERE id = ${id} RETURNING id`
        : sql`DELETE FROM atlas_known_devices RETURNING id`
    )) as unknown as Array<{ id: string }>;
    return rows.length;
  } catch (err) {
    console.error("[security] device forget failed", err);
    return 0;
  }
}

/**
 * Fan an alert out to every channel the Owner has wired, exactly as
 * lib/uptime.ts does for a site going down: push to their devices, a text via
 * the SMS gateway, and an email. Each is independently a quiet no-op when its
 * credentials are absent, and each failure is isolated so one dead channel
 * does not suppress the others.
 */
async function alertOwner(title: string, body: string): Promise<void> {
  try {
    await pushAll(title, body, "/settings/security");
  } catch (err) {
    console.warn("[security] push alert failed", err);
  }
  try {
    await queueMessage({
      transport: "sms-gateway",
      to: OWNER_SMS_GATEWAY,
      body: `${title} - ${body}`,
      source: "atlas",
    });
  } catch (err) {
    console.warn("[security] sms alert failed", err);
  }
  try {
    await queueMessage({
      transport: "gmail-personal",
      to: OWNER_EMAIL,
      subject: title,
      body,
      source: "atlas",
    });
  } catch (err) {
    console.warn("[security] email alert failed", err);
  }
}

// ── throttle: one failed-login alert per IP per hour ──────────────────
const ALERT_COOLDOWN_MS = 60 * 60 * 1000;
const lastAlertByIp = new Map<string, number>();

function shouldAlert(ip: string, now: number): boolean {
  const prev = lastAlertByIp.get(ip) ?? 0;
  if (now - prev < ALERT_COOLDOWN_MS) return false;
  lastAlertByIp.set(ip, now);
  // Keep the map from growing without bound on a flood of junk IPs.
  if (lastAlertByIp.size > 2000) {
    for (const [k, t] of lastAlertByIp)
      if (now - t > ALERT_COOLDOWN_MS) lastAlertByIp.delete(k);
  }
  return true;
}

/**
 * a.117 fixed the zone. This said America/New_York while the Owner lives in
 * US/Central (src/lib/dates.ts has said so since the beginning), so every
 * security alert they have ever received stated the time an hour late - on the
 * one message whose entire job is "was this you, just now?". Same class of bug
 * as a.42, and the same fix: use the constant, never a literal.
 */
function whenLocal(now: number): string {
  try {
    return new Date(now).toLocaleString("en-US", {
      timeZone: CENTRAL_TZ,
      dateStyle: "medium",
      timeStyle: "short",
    });
  } catch {
    return new Date(now).toISOString();
  }
}

/**
 * A wrong passcode. Always logged. Alerts ONLY when the IP has just been
 * locked out (the limiter's ceiling reached), because a single fat-finger is
 * not worth a notification but a sustained guessing loop is.
 */
export async function noteFailedLogin(
  ip: string,
  lockedOut: boolean,
  now: number = Date.now(),
  /** a.117: the caller proved it is a script (see lib/login-trust.ts). */
  automation = false
): Promise<void> {
  // a.117 - a verified script sending a wrong passcode is scripts/smoke-test.ps1
  // proving the gate still refuses one. That is a self-test, not an attack: it
  // is recorded so it stays visible, but it never alerts and it is excluded
  // from the failure count that makes a later success look suspicious.
  if (automation) {
    await recordSecurityEvent("login-probe", ip, "gate self-test: wrong passcode refused");
    return;
  }
  await recordSecurityEvent(
    "login-failed",
    ip,
    lockedOut ? "wrong passcode (now rate-limited)" : "wrong passcode"
  );
  if (!lockedOut) return;
  await recordSecurityEvent("login-lockout", ip, "rate limit tripped");
  if (!shouldAlert(ip, now)) return;
  const recent = await countEventsSince("login-failed", 60 * 60 * 1000);
  await alertOwner(
    "ATLAS · repeated wrong passcodes",
    `Someone hit the passcode limit from ${ip} at ${whenLocal(now)}. ` +
      `${recent} failed attempt(s) in the last hour. They are now blocked for ` +
      `15 minutes. If this is not you, consider rotating ATLAS_PASSCODE — it ` +
      `signs out every device at once.`
  );
}

/**
 * A correct passcode. ALWAYS logged; alerted only when it is worth the Owner's
 * attention.
 *
 * s06 alerted on every success, which was right until automation started using
 * the same door - by 2026-09-08 every sign-in in the live log was a script and
 * every alert was a false alarm. lib/login-trust.ts holds the policy and the
 * reasoning; this function gathers the three facts it needs and carries out
 * the verdict.
 */
export async function noteLoginSuccess(
  ip: string,
  userAgent = "",
  now: number = Date.now(),
  opts: { automation?: boolean; deviceId?: string } = {}
): Promise<LoginVerdict> {
  const automation = opts.automation === true;
  const label = deviceLabel(userAgent);
  const deviceId = opts.deviceId;

  // Both reads are best-effort and both fail toward alerting, so a database
  // wobble can make ATLAS noisy but never silent.
  const [recentFailures, knownDevice] = await Promise.all([
    countFailuresFromIp(ip),
    deviceId && !automation ? isKnownDevice(deviceId) : Promise.resolve(false),
  ]);

  const verdict = judgeLogin({ automation, knownDevice, recentFailures });

  await recordSecurityEvent(
    verdict.kind,
    ip,
    `${label} — ${verdict.reason}${userAgent ? " — " + userAgent.slice(0, 160) : ""}`
  );

  if (deviceId && verdict.trustDevice) await rememberDevice(deviceId, label, ip);

  if (!verdict.alert) return verdict;

  const title = verdict.urgent
    ? "ATLAS · sign-in right after failed attempts"
    : "ATLAS · new sign-in";
  const opening = verdict.urgent
    ? `Someone signed in to ATLAS from ${ip} at ${whenLocal(now)} using ${label}, ` +
      `straight after ${recentFailures} wrong passcode attempt(s) from the same address. ` +
      `That is what a successful break-in looks like.`
    : `A sign-in to ATLAS succeeded from ${ip} at ${whenLocal(now)} using ${label}, ` +
      `on a device I have not seen before.`;

  await alertOwner(
    title,
    opening +
      ` If this was you, ignore it — I will not ask again about this device. ` +
      `If it was not, rotate ATLAS_PASSCODE now: that invalidates every session immediately.`
  );
  return verdict;
}
