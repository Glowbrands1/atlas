import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  b64FromInt16,
  int16FromB64,
  downTo16k,
  demoteEl,
  engineNow,
  elEnabled,
  elActive,
  elIsPaused,
  elCold,
  elPause,
  elResume,
  elGoCold,
  elQueueContext,
  lastElDead,
} from "../agents";

/**
 * a.69 - first tests for the ElevenLabs track.
 *
 * agents.ts is 916 lines and had never been read by a test. Three things in
 * it are pure and testable off a device, and all three have already caused a
 * live fault:
 *
 *  - the PCM16 codec on both ends of the wire,
 *  - downTo16k, the anti-aliased decimator written in a.23 after Scribe v2
 *    heard "what is on my calendar for tomorrow" as "where is the toilet for
 *    more",
 *  - engineNow / demoteEl, the timed demotion lease written in a.20 after a
 *    transient outage stranded a device on the other engine permanently.
 *
 * The pause guards are here too. a.30's own comment says clearing the mute
 * clock is "the single most likely way to ship a regression in this feature".
 */

// ------------------------------------------------------- a browser, roughly

class MemoryStorage {
  private m = new Map<string, string>();
  getItem(k: string): string | null {
    return this.m.has(k) ? (this.m.get(k) as string) : null;
  }
  setItem(k: string, v: string): void {
    this.m.set(k, String(v));
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
  clear(): void {
    this.m.clear();
  }
  has(k: string): boolean {
    return this.m.has(k);
  }
}

let store: MemoryStorage;

function fakeWindow(search = ""): void {
  store = new MemoryStorage();
  vi.stubGlobal("window", {
    localStorage: store,
    location: { search },
    addEventListener: () => {},
  });
}

beforeEach(() => {
  delete process.env.NEXT_PUBLIC_VOICE_ENGINE;
  fakeWindow();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.NEXT_PUBLIC_VOICE_ENGINE;
});

// ------------------------------------------------------------ the PCM codec

describe("PCM16 base64 codec", () => {
  it("round-trips every sample exactly, extremes included", () => {
    // -32768 is the one that wraps if anyone ever writes the encode as a
    // multiply by 0x8000 on the positive side too.
    const src = new Int16Array([0, 1, -1, 32767, -32768, 12345, -12345]);
    const back = int16FromB64(b64FromInt16(src));
    expect(Array.from(back)).toEqual(Array.from(src));
  });

  it("round-trips a buffer larger than the 0x8000 chunk stride", () => {
    // The CHUNK loop exists because String.fromCharCode(...bytes) blows the
    // argument limit on a whole buffer. 40000 samples is 80000 bytes, so it
    // takes the loop three times round - a real 2.5 s of mic at 16 kHz.
    const src = new Int16Array(40000);
    for (let i = 0; i < src.length; i++) src[i] = ((i * 37) % 65536) - 32768;
    const back = int16FromB64(b64FromInt16(src));
    expect(back.length).toBe(src.length);
    expect(back[0]).toBe(src[0]);
    expect(back[39999]).toBe(src[39999]);
    expect(Array.from(back)).toEqual(Array.from(src));
  });

  it("survives a zero-length frame", () => {
    expect(int16FromB64(b64FromInt16(new Int16Array(0))).length).toBe(0);
  });

  it("decodes what it encodes without depending on the input's byte offset", () => {
    // b64FromInt16 passes byteOffset/byteLength explicitly. A subarray view
    // shares its parent's buffer, so dropping those arguments would silently
    // encode the WHOLE parent - a bug that only shows up on real audio.
    const parent = new Int16Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const view = parent.subarray(4);
    const back = int16FromB64(b64FromInt16(view));
    expect(Array.from(back)).toEqual([5, 6, 7, 8]);
  });
});

// ------------------------------------------------------------- the decimator

const MIC_RATE = 48000;

function tone(hz: number, n: number, rate = MIC_RATE): Float32Array {
  const f = new Float32Array(n);
  for (let i = 0; i < n; i++) f[i] = Math.sin((2 * Math.PI * hz * i) / rate);
  return f;
}

function tailRms(a: Int16Array): number {
  // Skip the filter's settling transient; measure the steady state.
  const from = Math.floor(a.length / 2);
  let s = 0;
  for (let i = from; i < a.length; i++) s += a[i] * a[i];
  return Math.sqrt(s / (a.length - from));
}

describe("downTo16k", () => {
  it("decimates 48 kHz to 16 kHz, one sample in three", () => {
    expect(downTo16k(new Float32Array(4800), MIC_RATE).length).toBe(1600);
    expect(downTo16k(new Float32Array(4801), MIC_RATE).length).toBe(1600);
    expect(downTo16k(new Float32Array(0), MIC_RATE).length).toBe(0);
  });

  it("returns Int16, never a float", () => {
    const out = downTo16k(tone(440, 3000), MIC_RATE);
    expect(out).toBeInstanceOf(Int16Array);
    for (const v of out) expect(Number.isInteger(v)).toBe(true);
  });

  it("clamps a hot mic instead of wrapping it", () => {
    // Without the Math.max/min clamp, a sample over 1.0 wraps from +32767 to
    // a large negative - a click on every peak, and the classic PCM bug.
    const hot = new Float32Array(6000).fill(2);
    const out = downTo16k(hot, MIC_RATE);
    const tail = Array.from(out.slice(out.length - 100));
    for (const v of tail) {
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThanOrEqual(32767);
    }
    const cold = new Float32Array(6000).fill(-2);
    const outNeg = downTo16k(cold, MIC_RATE);
    for (const v of Array.from(outNeg.slice(outNeg.length - 100))) {
      expect(v).toBeLessThan(0);
      expect(v).toBeGreaterThanOrEqual(-32768);
    }
  });

  it("passes speech-band energy through close to unchanged", () => {
    // 500 Hz is well inside the 7 kHz passband: a lowpass that eats this is
    // not a lowpass, it is a fault.
    const out = downTo16k(tone(500, 24000), MIC_RATE);
    expect(tailRms(out)).toBeGreaterThan(0.5 * 0.707 * 32767);
  });

  it("ACTUALLY removes the band that used to alias - the a.23 claim, measured", () => {
    // This is the test that would have caught "where is the toilet for more".
    // 12 kHz cannot be represented at a 16 kHz sample rate; undamped, it
    // folds back to 4 kHz and lands on top of the speech. Two Butterworth
    // sections at 7 kHz should leave it far below a passband tone.
    const speech = tailRms(downTo16k(tone(500, 24000), MIC_RATE));
    const alias = tailRms(downTo16k(tone(12000, 24000), MIC_RATE));
    expect(alias).toBeLessThan(speech / 10);
  });

  it("attenuates monotonically as the tone climbs past the corner", () => {
    const at1k = tailRms(downTo16k(tone(1000, 24000), MIC_RATE));
    const at7k = tailRms(downTo16k(tone(7000, 24000), MIC_RATE));
    const at14k = tailRms(downTo16k(tone(14000, 24000), MIC_RATE));
    expect(at7k).toBeLessThan(at1k);
    expect(at14k).toBeLessThan(at7k);
  });
});

// ------------------------------------------------------- engine selection

describe("engineNow", () => {
  it("is ElevenLabs by default", () => {
    expect(engineNow()).toBe("el");
  });

  it("answers rt with no window at all, so SSR never picks a socket engine", () => {
    vi.stubGlobal("window", undefined);
    expect(engineNow()).toBe("rt");
    expect(elEnabled()).toBe(false);
  });

  it("obeys the saved Settings pick either way", () => {
    store.setItem("atlas-el", "0");
    expect(engineNow()).toBe("rt");
    store.setItem("atlas-el", "1");
    expect(engineNow()).toBe("el");
  });

  it("lets NEXT_PUBLIC_VOICE_ENGINE decide only when nothing is saved", () => {
    process.env.NEXT_PUBLIC_VOICE_ENGINE = "rt";
    expect(engineNow()).toBe("rt");
    store.setItem("atlas-el", "1");
    expect(engineNow()).toBe("el"); // the saved pick outranks the env default
  });

  it("puts a live demotion above everything else", () => {
    store.setItem("atlas-el", "1");
    demoteEl(30);
    expect(engineNow()).toBe("rt");
  });

  it("expires the demotion instead of stranding the device on rt", () => {
    // a.20's whole point: on 8/17 a transient outage became a permanent
    // decision. The lease must end, and end by ITSELF.
    store.setItem("atlas-el", "1");
    store.setItem("atlas-el-until", String(Date.now() - 1));
    expect(engineNow()).toBe("el");
    expect(store.has("atlas-el-until")).toBe(false); // and it cleans up after itself
  });

  it("writes a lease that is a timestamp in the future, sized by the argument", () => {
    const before = Date.now();
    demoteEl(30);
    const until30 = Number(store.getItem("atlas-el-until"));
    expect(until30).toBeGreaterThanOrEqual(before + 30 * 60000);
    demoteEl(5);
    const until5 = Number(store.getItem("atlas-el-until"));
    expect(until5).toBeLessThan(until30);
  });

  it("defaults the demotion to 30 minutes", () => {
    const before = Date.now();
    demoteEl();
    expect(Number(store.getItem("atlas-el-until"))).toBeGreaterThanOrEqual(
      before + 30 * 60000
    );
  });

  it("falls back to rt when storage throws, rather than crashing voice-on", () => {
    vi.stubGlobal("window", {
      get localStorage(): never {
        throw new Error("private mode");
      },
      location: { search: "" },
      addEventListener: () => {},
    });
    expect(engineNow()).toBe("rt");
    expect(() => demoteEl()).not.toThrow();
  });
});

describe("elEnabled", () => {
  it("agrees with engineNow", () => {
    expect(elEnabled()).toBe(true);
    store.setItem("atlas-el", "0");
    expect(elEnabled()).toBe(false);
  });

  it("?el=1 is sticky - it survives the query string going away", () => {
    fakeWindow("?el=1");
    expect(elEnabled()).toBe(true);
    expect(store.getItem("atlas-el")).toBe("1");
  });

  it("?el=1 also lifts a live demotion, which is its job as an override", () => {
    fakeWindow("?el=1");
    store.setItem("atlas-el-until", String(Date.now() + 600000));
    expect(elEnabled()).toBe(true);
    expect(store.has("atlas-el-until")).toBe(false);
  });

  it("?el=0 sticks too", () => {
    fakeWindow("?el=0");
    expect(elEnabled()).toBe(false);
    expect(store.getItem("atlas-el")).toBe("0");
  });

  it("ignores an unrelated query string", () => {
    fakeWindow("?utm_source=iphone&el2=1");
    expect(store.has("atlas-el")).toBe(false);
    expect(elEnabled()).toBe(true);
  });
});

// -------------------------------------------------------------- pause guards

describe("el pause guards", () => {
  it("starts with no call, no pause, no cold, no cause of death", () => {
    expect(elActive()).toBe(false);
    expect(elIsPaused()).toBe(false);
    expect(elCold()).toBe(false);
    expect(lastElDead()).toBe("");
  });

  it("will not pause a call that is not running", () => {
    // If this guard goes, elIsPaused() reports a held call that does not
    // exist and the dock offers Resume on nothing.
    elPause();
    expect(elIsPaused()).toBe(false);
  });

  it("will not resume, or go cold, on a call that is not running", () => {
    expect(() => elResume()).not.toThrow();
    expect(() => elGoCold()).not.toThrow();
    expect(elIsPaused()).toBe(false);
  });

  it("takes a recap without complaint, however long", () => {
    expect(() => elQueueContext("y".repeat(50000))).not.toThrow();
    expect(() => elQueueContext("")).not.toThrow();
  });
});
