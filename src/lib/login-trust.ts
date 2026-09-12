import { timingSafeStringEqual } from "./auth";

/**
 * a.117 - who just signed in, and is it worth waking the Owner for?
 *
 * s06 alerted on EVERY successful sign-in. That was right when it shipped: the
 * Owner signs in rarely, so any sign-in was news. It stopped being right the
 * moment automation started using the same door. Read on 2026-09-08, every
 * successful sign-in in the live log was `curl/8.21.0` - Claude running a
 * smoke test or a verification pass after a deploy. Six alerts, six false
 * alarms, and the Owner's ask was exactly that: "don't tell me someone new
 * logged in when it was Claude. Tell me when it's a new person or something
 * unusual."
 *
 * An alert that is usually wrong is worse than no alert, because it trains the
 * person receiving it to swipe it away - including the one that mattered.
 *
 * THREE FACTS decide it, and this module is the only place that decides:
 *
 *   1. Did the caller present the automation secret? A header alone would be
 *      useless - anyone holding the passcode could add it and go quiet. It has
 *      to be a SECRET the passcode-holder does not automatically have, so
 *      knowing the passcode is never enough to sign in unnoticed.
 *   2. Is this a device that has signed in before? Not the IP: the Owner's
 *      phone changes IP constantly and a per-IP rule would alert on every
 *      sign-in from mobile data. A long-lived random device cookie survives
 *      IP changes and cannot be guessed.
 *   3. Were there real wrong-passcode attempts from this address just before?
 *      A success straight after failures is the shape of someone guessing
 *      their way in, and it OVERRIDES both of the above.
 *
 * Ordering matters and is deliberate: suspicion first, then automation, then a
 * known device. Rule 3 outranks rule 1 so that holding the automation secret
 * can never silence the one signal that means a break-in is in progress.
 *
 * Pure: no database, no SDK, no clock of its own. Every input arrives as an
 * argument, which is why the whole matrix is unit-testable.
 */

/** The header an automated caller uses to say "this is a script, not a person". */
export const AUTOMATION_HEADER = "x-atlas-automation";

/** The long-lived cookie that lets ATLAS recognise a browser it has seen. */
export const DEVICE_COOKIE = "atlas_device";

/** One year. The point is to outlive the 30-day session, not to expire with it. */
export const DEVICE_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

/**
 * How far back a wrong passcode still makes a later success suspicious.
 * Six hours: long enough to cover a slow overnight guessing loop, short enough
 * that one fat-fingered attempt on Monday does not colour Friday's sign-in.
 */
export const SUSPICION_WINDOW_MS = 6 * 60 * 60 * 1000;

/**
 * The shared secret an automated caller must present. ATLAS_AUTOMATION_SECRET
 * when it exists, otherwise CRON_SECRET.
 *
 * The fallback is not laziness. CRON_SECRET is already set in the deployed
 * environment and already authorises /api/reflect, /api/pulse and every
 * /api/admin route - anyone holding it can do far more than mute a
 * notification, so re-using it grants no new power and means this works the
 * moment it deploys instead of waiting on a new variable being added by hand.
 * Setting ATLAS_AUTOMATION_SECRET separates the two whenever the Owner wants.
 *
 * Returns null when NEITHER is set, and a null secret can never be matched -
 * an unconfigured system alerts on everything rather than silently trusting
 * an empty string.
 */
export function automationSecret(): string | null {
  const explicit = process.env.ATLAS_AUTOMATION_SECRET?.trim();
  if (explicit) return explicit;
  const cron = process.env.CRON_SECRET?.trim();
  if (cron) return cron;
  return null;
}

/**
 * Whether this request carries the automation secret. Fails closed on every
 * ambiguous input: no secret configured, no header, an empty header. The
 * comparison is timing-safe because this value is a secret being checked on a
 * public endpoint, which is the exact shape a.52 fixed for the session cookie.
 */
export function isAutomationRequest(headers: {
  get(name: string): string | null;
}): boolean {
  const secret = automationSecret();
  if (!secret) return false;
  const presented = headers.get(AUTOMATION_HEADER)?.trim();
  if (!presented) return false;
  return timingSafeStringEqual(presented, secret);
}

/** A device id is 'dev_' and 32 hex characters. Anything else is not one. */
const DEVICE_ID_RE = /^dev_[0-9a-f]{32}$/;

export function isDeviceId(value: string | undefined | null): boolean {
  return typeof value === "string" && DEVICE_ID_RE.test(value);
}

export function newDeviceId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return "dev_" + hex;
}

/**
 * The id this response should carry. A browser that already has a valid one
 * keeps it - that is what makes it recognisable next time. Anything missing or
 * malformed gets a fresh one.
 *
 * Note what this deliberately does NOT do: it does not check whether the id is
 * KNOWN. A cookie the Owner has forgotten, or one an attacker invented, is
 * carried forward as-is and then fails the lookup, which alerts. Re-using the
 * id is what makes "forget this device" behave sensibly: the next sign-in from
 * that browser alerts once and is then trusted again.
 */
export function deviceIdFor(cookieValue: string | undefined | null): string {
  return isDeviceId(cookieValue) ? (cookieValue as string) : newDeviceId();
}

/**
 * A user agent in words. Not analytics - this is the line the Owner reads at
 * 2 a.m. deciding whether the sign-in was theirs, so it says "Safari on iPhone"
 * rather than a 140-character version string. Unrecognised agents fall back to
 * a trimmed copy of what was sent, never to "unknown": the raw string is a
 * real clue and hiding it would be worse than an ugly one.
 */
export function deviceLabel(userAgent: string | undefined | null): string {
  const ua = (userAgent ?? "").trim();
  if (!ua) return "an unnamed client";

  // Scripts first: they identify themselves plainly and are the common case
  // here, and several of them also contain browser-ish words further along.
  if (/^curl\//i.test(ua)) return "curl (a script)";
  if (/^PowerShell\/|WindowsPowerShell/i.test(ua)) return "PowerShell (a script)";
  if (/^python-requests\/|^httpie\//i.test(ua)) return "a Python script";
  if (/^node(-fetch)?\/|^undici\//i.test(ua)) return "a Node script";
  if (/\bbot\b|crawler|spider/i.test(ua)) return "a bot";

  const os = /iPhone/i.test(ua)
    ? "iPhone"
    : /iPad/i.test(ua)
      ? "iPad"
      : /Android/i.test(ua)
        ? "Android"
        : /Windows/i.test(ua)
          ? "Windows"
          : /Mac OS X|Macintosh/i.test(ua)
            ? "Mac"
            : /Linux/i.test(ua)
              ? "Linux"
              : "";

  // Order matters: Edge and Chrome both claim Safari, Chrome claims Safari.
  const browser = /Edg\//i.test(ua)
    ? "Edge"
    : /OPR\/|Opera/i.test(ua)
      ? "Opera"
      : /Firefox\//i.test(ua)
        ? "Firefox"
        : /Chrome\//i.test(ua)
          ? "Chrome"
          : /Safari\//i.test(ua)
            ? "Safari"
            : "";

  if (browser && os) return browser + " on " + os;
  if (browser) return browser;
  if (os) return os;
  return ua.slice(0, 60);
}

export type LoginEventKind =
  | "login-success"
  | "login-known-device"
  | "login-automation";

export interface LoginFacts {
  /** The request presented the automation secret. */
  automation: boolean;
  /** The device cookie matched a device that has signed in before. */
  knownDevice: boolean;
  /** REAL wrong-passcode attempts from this address inside SUSPICION_WINDOW_MS. */
  recentFailures: number;
}

export interface LoginVerdict {
  /** Whether to interrupt the Owner: push, text and email. */
  alert: boolean;
  /** What to write in the durable log. */
  kind: LoginEventKind;
  /** One clause explaining the decision, for the log and the alert body. */
  reason: string;
  /** A success straight after failed attempts - the break-in shape. */
  urgent: boolean;
  /** Whether this device should be recognised silently next time. */
  trustDevice: boolean;
}

/**
 * The whole policy, in one function, with the order it is applied written into
 * the branches rather than left to the caller.
 */
export function judgeLogin(facts: LoginFacts): LoginVerdict {
  // 1. Suspicion outranks everything, including the automation secret. A
  //    correct passcode arriving right after wrong ones is the one case where
  //    a false alarm is cheaper than a missed alarm.
  if (facts.recentFailures > 0) {
    return {
      alert: true,
      urgent: true,
      kind: facts.automation ? "login-automation" : "login-success",
      reason:
        "signed in after " +
        facts.recentFailures +
        " failed attempt" +
        (facts.recentFailures === 1 ? "" : "s") +
        " from the same address",
      trustDevice: !facts.automation,
    };
  }

  // 2. A verified script. Logged in full, never alerted - this is the case
  //    the Owner asked for.
  if (facts.automation) {
    return {
      alert: false,
      urgent: false,
      kind: "login-automation",
      reason: "automated sign-in with the automation secret",
      trustDevice: false,
    };
  }

  // 3. A browser ATLAS has seen sign in before. Not a new person.
  if (facts.knownDevice) {
    return {
      alert: false,
      urgent: false,
      kind: "login-known-device",
      reason: "a device that has signed in before",
      trustDevice: true,
    };
  }

  // 4. Everything else: a person on a device ATLAS does not recognise.
  return {
    alert: true,
    urgent: false,
    kind: "login-success",
    reason: "a device ATLAS has not seen before",
    trustDevice: true,
  };
}
