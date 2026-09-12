import { describe, it, expect } from "vitest";
import {
  minutesBand,
  pillText,
  minutesWarning,
  shouldSpeakWarning,
  MINUTES_LOW,
  MINUTES_CRITICAL,
  MINUTES_SPOKEN,
} from "../voicestatus";

describe("minutesBand", () => {
  it("unknown is ok, and the thresholds are inclusive at the low end", () => {
    expect(minutesBand(null)).toBe("ok");
    expect(minutesBand(NaN)).toBe("ok");
    expect(minutesBand(MINUTES_LOW + 1)).toBe("ok");
    expect(minutesBand(MINUTES_LOW)).toBe("low");
    expect(minutesBand(MINUTES_CRITICAL + 1)).toBe("low");
    expect(minutesBand(MINUTES_CRITICAL)).toBe("critical");
    expect(minutesBand(1)).toBe("critical");
    expect(minutesBand(0)).toBe("empty");
    expect(minutesBand(-3)).toBe("empty");
  });
  it("the spoken threshold sits inside critical", () => {
    expect(MINUTES_SPOKEN).toBeLessThan(MINUTES_CRITICAL);
    expect(MINUTES_CRITICAL).toBeLessThan(MINUTES_LOW);
  });
});

describe("pillText", () => {
  const base = {
    paused: false,
    label: "Listening",
    engine: "el" as const,
    failedOver: false,
    diagnostics: false,
    minutes: null,
  };
  it("says only the state when diagnostics are off and minutes are fine", () => {
    expect(pillText(base)).toBe("Listening");
    expect(pillText({ ...base, minutes: 90 })).toBe("Listening");
    expect(pillText({ ...base, engine: "rt" })).toBe("Listening");
  });
  it("names the engine only with diagnostics on", () => {
    expect(pillText({ ...base, diagnostics: true })).toBe("ElevenLabs · Listening");
    expect(pillText({ ...base, diagnostics: true, engine: "rt" })).toBe("Built-in · Listening");
  });
  it("says Backup voice after a failover, whatever diagnostics say", () => {
    expect(pillText({ ...base, engine: "rt", failedOver: true })).toBe("Backup voice · Listening");
    expect(pillText({ ...base, engine: "rt", failedOver: true, diagnostics: true, label: "Speaking" })).toBe(
      "Backup voice · Speaking"
    );
  });
  it("shows minutes only when they are low, and only on ElevenLabs", () => {
    expect(pillText({ ...base, minutes: 20 })).toBe("Listening · 20 min left");
    expect(pillText({ ...base, minutes: 4.6 })).toBe("Listening · 5 min left");
    expect(pillText({ ...base, minutes: 0 })).toBe("Listening · out of minutes");
    expect(pillText({ ...base, engine: "rt", minutes: 3 })).toBe("Listening");
  });
  it("paused wins over everything", () => {
    expect(pillText({ ...base, paused: true, minutes: 2, failedOver: true })).toBe("Paused — tap to resume");
  });
});

describe("spoken warning", () => {
  it("fires once, at or under the threshold, never at zero", () => {
    expect(shouldSpeakWarning(MINUTES_SPOKEN, false)).toBe(true);
    expect(shouldSpeakWarning(MINUTES_SPOKEN + 1, false)).toBe(false);
    expect(shouldSpeakWarning(2, true)).toBe(false);
    expect(shouldSpeakWarning(0, false)).toBe(false);
    expect(shouldSpeakWarning(null, false)).toBe(false);
  });
  it("the sentence names the number and the fallback", () => {
    expect(minutesWarning(4.4)).toContain("4 minutes");
    expect(minutesWarning(1)).toContain("1 minute ");
    expect(minutesWarning(0.2)).toContain("1 minute ");
    expect(minutesWarning(3)).toMatch(/backup voice/);
  });
});
