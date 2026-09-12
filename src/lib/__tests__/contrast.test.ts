import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  hexToRgb,
  relativeLuminance,
  contrastRatio,
  meets,
  oklchToHex,
  type Oklch,
  AA_TEXT,
  AA_NON_TEXT,
} from "../contrast";
import { KIND, KIND_ORDER, MAP_BACKGROUND } from "../mapkinds";

/**
 * a.60, item E4. rate-s43 left contrast as one of two accessibility items
 * that were never MEASURED. Measuring it once in a session produces a number
 * that is true for one afternoon; measuring it here means the next person to
 * pick a nicer teal finds out at build time.
 */

describe("the instrument itself", () => {
  it("matches the WCAG reference values", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    // The canonical mid-grey example: #767676 is the darkest grey that still
    // clears 4.5:1 on white, which is why it turns up in every WCAG doc.
    expect(contrastRatio("#767676", "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#777777", "#ffffff")).toBeLessThan(4.5);
  });

  it("does not care which colour is named first", () => {
    expect(contrastRatio("#123456", "#abcdef")).toBeCloseTo(
      contrastRatio("#abcdef", "#123456"),
      10
    );
  });

  it("never returns less than 1", () => {
    for (const c of ["#000000", "#ffffff", "#8a2be2", "#09090b"])
      expect(contrastRatio(c, c)).toBeGreaterThanOrEqual(1);
  });

  it("reads short hex and a missing hash the same as the long form", () => {
    expect(hexToRgb("#fff")).toEqual({ r: 255, g: 255, b: 255 });
    expect(hexToRgb("abc")).toEqual(hexToRgb("#aabbcc"));
  });

  it("refuses something that is not a colour", () => {
    for (const bad of ["", "#12345", "rgb(0,0,0)", "#gggggg"])
      expect(() => hexToRgb(bad), bad).toThrow();
  });

  it("puts black at zero luminance and white at one", () => {
    expect(relativeLuminance("#000000")).toBeCloseTo(0, 10);
    expect(relativeLuminance("#ffffff")).toBeCloseTo(1, 10);
  });
});

describe("the System map palette, measured", () => {
  /**
   * WCAG 1.4.3. Every label on every box.
   */
  it("puts every label at AA against its own box", () => {
    for (const k of KIND_ORDER) {
      const ratio = contrastRatio(KIND[k].text, KIND[k].fill);
      expect(ratio, k + " label on " + KIND[k].fill + " is " + ratio.toFixed(2)).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  /**
   * WCAG 1.4.11, and the one thing on the map that actually failed: group's
   * border was #52525b, 2.57:1 against the page. It carries meaning - it is
   * how you tell an area from everything else - so 3:1 is the floor, and it
   * was under it.
   */
  it("puts every border at AA against the page behind it", () => {
    for (const k of KIND_ORDER) {
      const ratio = contrastRatio(KIND[k].stroke, MAP_BACKGROUND);
      expect(ratio, k + " border " + KIND[k].stroke + " is " + ratio.toFixed(2)).toBeGreaterThanOrEqual(AA_NON_TEXT);
    }
  });

  it("keeps the border visible against its own box too", () => {
    for (const k of KIND_ORDER)
      expect(meets(KIND[k].stroke, KIND[k].fill, AA_NON_TEXT), k).toBe(true);
  });

  /** The specific regression: nobody may quietly put #52525b back. */
  it("does not let group's border go back to the shade that failed", () => {
    expect(contrastRatio("#52525b", MAP_BACKGROUND)).toBeLessThan(AA_NON_TEXT);
    expect(KIND.group.stroke).not.toBe("#52525b");
  });
});

/**
 * a.86 - the Ember palette itself, read from globals.css so the numbers are
 * about what ships. rate-s48 flagged this row "carried, stale": the restyle
 * recoloured every utility class and nobody had measured the result. Two of
 * the three caption greys failed AA; they are fixed, and now pinned.
 */
describe("the Ember @theme palette, measured from globals.css", () => {
  const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
  // Bounded to the @theme block, NOT sliced to end of file. There are two
  // palettes in this sheet now — the dark one here and its light twin below
  // it — and a slice-to-end read the light emerald as if it were the dark
  // one, then measured it against the dark ground and failed at 2.79:1.
  // The test was right that something was wrong and wrong about what.
  const theme = css.slice(css.indexOf("@theme {"), css.indexOf("EMBER, IN LIGHT"));
  const tok: Record<string, string> = {};
  for (const m of theme.matchAll(/--color-([a-z]+-\d+):\s*(#[0-9a-fA-F]{6})/g)) tok[m[1]] = m[2];

  it("found the palette", () => {
    expect(tok["zinc-950"]).toBeDefined();
    expect(tok["zinc-500"]).toBeDefined();
    expect(tok["emerald-400"]).toBeDefined();
  });

  it("every caption grey clears AA text contrast on the page and on cards", () => {
    for (const fg of ["zinc-300", "zinc-400", "zinc-500", "zinc-600"])
      for (const bg of ["zinc-950", "zinc-900"]) {
        const r = contrastRatio(tok[fg], tok[bg]);
        expect(r, fg + " on " + bg + " is " + r.toFixed(2)).toBeGreaterThanOrEqual(AA_TEXT);
      }
    // the one surface darker-than-page text also lands on
    const r = contrastRatio(tok["zinc-500"], tok["zinc-800"]);
    expect(r, "zinc-500 on zinc-800 is " + r.toFixed(2)).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("the ember accent reads as text on the page", () => {
    for (const fg of ["emerald-300", "emerald-400", "emerald-500"]) {
      const r = contrastRatio(tok[fg], tok["zinc-950"]);
      expect(r, fg + " is " + r.toFixed(2)).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it("the greys still step in the right order", () => {
    const lum = (k: string) => relativeLuminance(tok[k]);
    expect(lum("zinc-400")).toBeGreaterThan(lum("zinc-500"));
    expect(lum("zinc-500")).toBeGreaterThan(lum("zinc-600"));
    expect(lum("zinc-600")).toBeGreaterThan(lum("zinc-700"));
  });
});

/**
 * The light half of Ember, and the token layer underneath it.
 *
 * This is the half that had never been measured. Light mode reached two
 * routes out of twenty, so there was nothing much to measure; now every
 * route follows the theme and the numbers have to hold on a white ground as
 * well as a black one — which is the harder direction, because a saturated
 * hue that reads beautifully on near-black is usually too light on paper.
 *
 * The neutrals are aliased to the token layer rather than written as hex, so
 * measuring them means resolving `oklch(from var(--surface-1) calc(l - k) c h)`
 * the way a browser would. That resolution is done here rather than mocked:
 * a test that assumed the arithmetic would be measuring its own assumption.
 */
describe("the light half of Ember, measured", () => {
  const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
  const tokens = readFileSync(new URL("../../styles/tokens.css", import.meta.url), "utf8");

  /** The three generator variables, read from tokens.css rather than assumed. */
  const gen = (name: string): number => {
    const m = tokens.match(new RegExp("--" + name + ":\\s*([0-9.]+)"));
    if (!m) throw new Error("generator variable not found: " + name);
    return Number(m[1]);
  };
  const CHROMA = gen("chroma-base");
  const HUE = gen("hue-base");

  /**
   * The light surfaces, read from the bare :root block of tokens.css — the
   * one that is NOT inside a dark media query or a [data-theme] selector.
   */
  const lightSurfaces: Record<string, Oklch> = {};
  {
    const bare = tokens.slice(0, tokens.indexOf("@media (prefers-color-scheme: dark)"));
    for (const m of bare.matchAll(/--(surface-\d):\s*oklch\(([0-9.]+)%/g))
      lightSurfaces[m[1]] = { L: Number(m[2]) / 100, C: CHROMA, h: HUE };
  }

  it("resolved the light surfaces from the token layer", () => {
    expect(Object.keys(lightSurfaces).sort()).toEqual([
      "surface-1", "surface-2", "surface-3", "surface-4", "surface-5",
    ]);
    // Light means light: the app ground must be near-white, not mid-grey.
    expect(relativeLuminance(oklchToHex(lightSurfaces["surface-1"]))).toBeGreaterThan(0.9);
  });

  /** The explicit-light block, which is the one an actual toggle produces. */
  const light = css.slice(css.indexOf(':root[data-theme="light"]'));
  const hex: Record<string, string> = {};
  for (const m of light.matchAll(/--color-([a-z]+-\d+):\s*(#[0-9a-fA-F]{6})/g)) hex[m[1]] = m[2];
  /** The neutrals, resolved from their `calc(l - k * var(--contrast))` form. */
  const grey: Record<string, string> = {};
  for (const m of light.matchAll(
    /--color-(zinc-\d+):\s*oklch\(from var\(--surface-1\) calc\(l - ([0-9.]+) \* var\(--contrast\)\) c h\)/g
  ))
    grey[m[1]] = oklchToHex({
      L: lightSurfaces["surface-1"].L - Number(m[2]), // --contrast is 1 by default
      C: CHROMA,
      h: HUE,
    });

  it("found both halves of the light palette", () => {
    // Aliased neutrals (var(--surface-N)) are deliberately absent from both
    // maps: they ARE the surfaces, so measuring them against themselves
    // would prove nothing. What must be here are the derived inks.
    for (const k of ["zinc-300", "zinc-400", "zinc-500", "zinc-600"])
      expect(grey[k], k + " is not a derived ink").toBeDefined();
    for (const k of ["emerald-300", "amber-300", "cyan-400"])
      expect(hex[k], k + " is not a light tint").toBeDefined();
  });

  it("every caption grey clears AA on the light page and on light cards", () => {
    for (const fg of ["zinc-300", "zinc-400", "zinc-500", "zinc-600"])
      for (const bg of ["surface-1", "surface-2"]) {
        const r = contrastRatio(grey[fg], oklchToHex(lightSurfaces[bg]));
        expect(r, `${fg} on ${bg} is ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_TEXT);
      }
  });

  it("every chromatic tint clears AA on the light page", () => {
    // All 27 of them, not a sample: they were computed in one pass, so if
    // the method is wrong it is wrong for all of them at once.
    const names = Object.keys(hex).filter((k) => !k.startsWith("zinc-"));
    expect(names.length).toBeGreaterThanOrEqual(27);
    for (const fg of names) {
      const r = contrastRatio(hex[fg], oklchToHex(lightSurfaces["surface-2"]));
      expect(r, `${fg} (${hex[fg]}) is ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it("the greys step in the right order, including the deliberate 500/600 kink", () => {
    const lum = (k: string) => relativeLuminance(grey[k]);
    // Inverted from dark: on a light ground, LESS prominent means LIGHTER.
    expect(lum("zinc-300")).toBeLessThan(lum("zinc-400"));
    expect(lum("zinc-400")).toBeLessThan(lum("zinc-500"));
    // 600 is less prominent than 500 in the dark ramp too. It looks like a
    // mistake and is not: the dark ramp lifts 500/600 above 700 so caption
    // text clears 4.5:1, and the flip has to preserve that ordering or the
    // captions it was protecting go under.
    expect(lum("zinc-500")).toBeLessThan(lum("zinc-600"));
  });

  it("no light tint was clipped into a different colour on the way in", () => {
    // The failure this guards is silent by construction. The first draft
    // multiplied chroma at low lightness, left the sRGB gamut, and every
    // channel clamped to zero: amber-300 came out #360000, a colour with no
    // amber in it. Round-tripping catches it because a clipped colour cannot
    // return the chroma it was asked for.
    for (const [name, value] of Object.entries(hex)) {
      if (name.startsWith("zinc-")) continue;
      const { r, g, b } = hexToRgb(value);
      // A clipped tint collapses onto a gamut edge — two channels at 0.
      const atZero = [r, g, b].filter((c) => c === 0).length;
      expect(atZero, `${name} (${value}) looks clipped`).toBeLessThan(2);
    }
  });
});

describe("the System map's ground is actually painted", () => {
  /**
   * Every number in the "System map palette" block above is measured against
   * MAP_BACKGROUND. That was a claim about a colour nothing applied: the map
   * inherited the page, the page was always dark, and the premise held by
   * luck. Light mode is where the luck runs out — so the ground is now a real
   * declaration, and these two must not drift apart.
   */
  const app = readFileSync(new URL("../../styles/app.css", import.meta.url), "utf8");

  it("paints it, in a rule that does not depend on the theme", () => {
    const rule = app.slice(app.indexOf(".map-canvas"), app.indexOf(".map-canvas") + 200);
    expect(rule).toContain("background:");
    // Not inside a light or dark guard: the map is dark in both themes.
    const before = app.slice(0, app.indexOf(".map-canvas"));
    const openMedia = (before.match(/@media/g) ?? []).length;
    const closed = (before.match(/^}/gm) ?? []).length;
    expect(openMedia, "the map ground must not sit inside a media query").toBeLessThanOrEqual(closed);
  });

  it("paints the SAME colour the palette was measured against", () => {
    const m = app.match(/\.map-canvas\s*\{[^}]*background:\s*(#[0-9a-fA-F]{6})/);
    expect(m, ".map-canvas has no hex background").not.toBeNull();
    expect(m![1].toLowerCase()).toBe(MAP_BACKGROUND.toLowerCase());
  });
});
