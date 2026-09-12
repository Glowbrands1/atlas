import { describe, it, expect, beforeEach, afterAll } from "vitest";
import {
  AUTOMATION_HEADER,
  DEVICE_COOKIE,
  automationSecret,
  deviceIdFor,
  deviceLabel,
  isAutomationRequest,
  isDeviceId,
  judgeLogin,
  newDeviceId,
} from "../login-trust";

/**
 * a.117 - the policy that decides whether a sign-in wakes the Owner.
 *
 * The bug being pinned: s06 alerted on EVERY successful sign-in, and by
 * 2026-09-08 every sign-in in the live log was `curl/8.21.0` — a script. Six
 * alerts, six false alarms. An alert that is usually wrong trains the person
 * receiving it to ignore the one that matters, so the failure mode these tests
 * guard against is not "too quiet", it is "noisy enough to be ignored" and, on
 * the other side, "silent when someone actually got in".
 */

const KEYS = ["ATLAS_AUTOMATION_SECRET", "CRON_SECRET"] as const;
const saved: Record<string, string | undefined> = {};
for (const k of KEYS) saved[k] = process.env[k];

beforeEach(() => {
  for (const k of KEYS) delete process.env[k];
});

afterAll(() => {
  for (const k of KEYS)
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
});

function headers(values: Record<string, string>) {
  return {
    get: (name: string) => values[name.toLowerCase()] ?? null,
  };
}

// ------------------------------------------------------------ the secret

describe("automationSecret", () => {
  it("prefers its own variable and falls back to CRON_SECRET", () => {
    process.env.CRON_SECRET = "cron";
    expect(automationSecret()).toBe("cron");
    process.env.ATLAS_AUTOMATION_SECRET = "own";
    expect(automationSecret()).toBe("own");
  });

  it("is null when neither is set, and when either is only whitespace", () => {
    expect(automationSecret()).toBeNull();
    process.env.ATLAS_AUTOMATION_SECRET = "   ";
    expect(automationSecret()).toBeNull();
    process.env.CRON_SECRET = "  ";
    expect(automationSecret()).toBeNull();
  });
});

describe("isAutomationRequest", () => {
  it("accepts the right secret", () => {
    process.env.CRON_SECRET = "s3cret";
    expect(isAutomationRequest(headers({ [AUTOMATION_HEADER]: "s3cret" }))).toBe(true);
  });

  it("rejects a wrong secret, and one that is merely a prefix", () => {
    process.env.CRON_SECRET = "s3cret";
    expect(isAutomationRequest(headers({ [AUTOMATION_HEADER]: "nope" }))).toBe(false);
    expect(isAutomationRequest(headers({ [AUTOMATION_HEADER]: "s3cre" }))).toBe(false);
    expect(isAutomationRequest(headers({ [AUTOMATION_HEADER]: "s3crett" }))).toBe(false);
  });

  /**
   * The property that makes this safe to put on a public endpoint: claiming to
   * be automation is not enough, you have to KNOW something. Otherwise anyone
   * holding the passcode could add one header and break in silently.
   */
  it("cannot be claimed without the secret, however the header is shaped", () => {
    expect(isAutomationRequest(headers({}))).toBe(false);
    expect(isAutomationRequest(headers({ [AUTOMATION_HEADER]: "" }))).toBe(false);
    expect(isAutomationRequest(headers({ [AUTOMATION_HEADER]: "anything" }))).toBe(false);
    expect(isAutomationRequest(headers({ [AUTOMATION_HEADER]: "true" }))).toBe(false);
  });

  it("an empty header never matches an unset secret - the both-blank trap", () => {
    // The shape that would make the whole guard a no-op: "" === "" is true.
    expect(isAutomationRequest(headers({ [AUTOMATION_HEADER]: "" }))).toBe(false);
    process.env.CRON_SECRET = "";
    expect(isAutomationRequest(headers({ [AUTOMATION_HEADER]: "" }))).toBe(false);
  });

  it("ignores surrounding whitespace on the header", () => {
    process.env.CRON_SECRET = "s3cret";
    expect(isAutomationRequest(headers({ [AUTOMATION_HEADER]: "  s3cret  " }))).toBe(true);
  });
});

// ------------------------------------------------------------ device ids

describe("device ids", () => {
  it("mints ids that are recognisably ids", () => {
    const id = newDeviceId();
    expect(isDeviceId(id)).toBe(true);
    expect(id).toMatch(/^dev_[0-9a-f]{32}$/);
  });

  it("never mints the same one twice", () => {
    const seen = new Set(Array.from({ length: 200 }, () => newDeviceId()));
    expect(seen.size).toBe(200);
  });

  it("rejects anything that is not one", () => {
    expect(isDeviceId(undefined)).toBe(false);
    expect(isDeviceId(null)).toBe(false);
    expect(isDeviceId("")).toBe(false);
    expect(isDeviceId("dev_")).toBe(false);
    expect(isDeviceId("dev_XYZ")).toBe(false);
    expect(isDeviceId("dev_" + "f".repeat(31))).toBe(false);
    expect(isDeviceId("dev_" + "f".repeat(33))).toBe(false);
    expect(isDeviceId("dev_" + "F".repeat(32))).toBe(false); // hex is lower case
    expect(isDeviceId("../../etc/passwd")).toBe(false);
  });

  it("keeps a valid cookie so the browser stays recognisable", () => {
    const existing = newDeviceId();
    expect(deviceIdFor(existing)).toBe(existing);
  });

  it("mints a fresh one when the cookie is missing or junk", () => {
    expect(isDeviceId(deviceIdFor(undefined))).toBe(true);
    expect(isDeviceId(deviceIdFor(""))).toBe(true);
    expect(isDeviceId(deviceIdFor("not-an-id"))).toBe(true);
    expect(deviceIdFor("not-an-id")).not.toBe("not-an-id");
  });

  it("names the cookie something that cannot be confused with the session", () => {
    expect(DEVICE_COOKIE).toBe("atlas_device");
    expect(DEVICE_COOKIE).not.toBe("atlas_session");
  });
});

// ------------------------------------------------------------ the label

describe("deviceLabel", () => {
  it("names the scripts plainly - this is the case the Owner kept being woken by", () => {
    expect(deviceLabel("curl/8.21.0")).toBe("curl (a script)");
    expect(deviceLabel("PowerShell/7.4.1")).toBe("PowerShell (a script)");
    expect(deviceLabel("python-requests/2.31.0")).toBe("a Python script");
    expect(deviceLabel("node/22.1.0")).toBe("a Node script");
  });

  it("names real browsers the way a person would", () => {
    expect(
      deviceLabel(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
      )
    ).toBe("Safari on iPhone");
    expect(
      deviceLabel(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36"
      )
    ).toBe("Chrome on Windows");
    expect(
      deviceLabel(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0"
      )
    ).toBe("Edge on Windows");
    expect(
      deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Gecko/20100101 Firefox/130.0")
    ).toBe("Firefox on Mac");
  });

  it("does not let Chrome and Edge hide behind Safari", () => {
    // Every one of these strings contains the word Safari. Getting the order
    // wrong labels the Owner's laptop as an iPhone browser.
    const chrome =
      "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";
    expect(deviceLabel(chrome)).toBe("Chrome on Android");
  });

  it("falls back to the raw agent rather than hiding it", () => {
    expect(deviceLabel("SomeNewThing/1.0")).toBe("SomeNewThing/1.0");
    expect(deviceLabel("")).toBe("an unnamed client");
    expect(deviceLabel(undefined)).toBe("an unnamed client");
    expect(deviceLabel(null)).toBe("an unnamed client");
  });

  it("does not run away with a hostile 4 kB user agent", () => {
    expect(deviceLabel("x".repeat(4000)).length).toBeLessThanOrEqual(60);
  });
});

// ------------------------------------------------------------ the policy

describe("judgeLogin", () => {
  const base = { automation: false, knownDevice: false, recentFailures: 0 };

  it("alerts for a person on a device it has never seen - the real 'someone new'", () => {
    const v = judgeLogin(base);
    expect(v.alert).toBe(true);
    expect(v.urgent).toBe(false);
    expect(v.kind).toBe("login-success");
    expect(v.trustDevice).toBe(true);
    expect(v.reason).toMatch(/not seen before/);
  });

  it("stays quiet for a verified script - the whole point of a.117", () => {
    const v = judgeLogin({ ...base, automation: true });
    expect(v.alert).toBe(false);
    expect(v.kind).toBe("login-automation");
  });

  it("never hands a script a trusted device", () => {
    // Otherwise a curl call would leave behind a cookie that a later,
    // unverified call could present to buy itself silence.
    expect(judgeLogin({ ...base, automation: true }).trustDevice).toBe(false);
    expect(
      judgeLogin({ ...base, automation: true, knownDevice: true }).trustDevice
    ).toBe(false);
  });

  it("stays quiet for a device that has signed in before", () => {
    const v = judgeLogin({ ...base, knownDevice: true });
    expect(v.alert).toBe(false);
    expect(v.kind).toBe("login-known-device");
    expect(v.trustDevice).toBe(true);
  });

  /**
   * The rule that must outrank every other rule. If holding the automation
   * secret could silence this, the secret would be a skeleton key for a quiet
   * break-in — so suspicion is checked FIRST, on purpose.
   */
  it("ALWAYS alerts after real failed attempts - even for a script", () => {
    for (const facts of [
      { ...base, recentFailures: 1 },
      { ...base, recentFailures: 4, knownDevice: true },
      { ...base, recentFailures: 4, automation: true },
      { ...base, recentFailures: 9, automation: true, knownDevice: true },
    ]) {
      const v = judgeLogin(facts);
      expect(v.alert, JSON.stringify(facts)).toBe(true);
      expect(v.urgent, JSON.stringify(facts)).toBe(true);
    }
  });

  it("counts the attempts in the reason, and gets the plural right", () => {
    expect(judgeLogin({ ...base, recentFailures: 1 }).reason).toContain("1 failed attempt from");
    expect(judgeLogin({ ...base, recentFailures: 3 }).reason).toContain("3 failed attempts from");
  });

  it("every verdict carries a reason worth reading", () => {
    for (const facts of [
      base,
      { ...base, automation: true },
      { ...base, knownDevice: true },
      { ...base, recentFailures: 2 },
    ]) {
      expect(judgeLogin(facts).reason.length).toBeGreaterThan(15);
    }
  });

  it("only ever alerts on the two shapes the Owner asked for", () => {
    // Quiet: a known device, or a verified script, with nothing suspicious.
    expect(judgeLogin({ ...base, knownDevice: true }).alert).toBe(false);
    expect(judgeLogin({ ...base, automation: true }).alert).toBe(false);
    expect(judgeLogin({ ...base, automation: true, knownDevice: true }).alert).toBe(false);
    // Loud: a new device, or anything after failures.
    expect(judgeLogin(base).alert).toBe(true);
    expect(judgeLogin({ ...base, recentFailures: 1 }).alert).toBe(true);
  });
});
