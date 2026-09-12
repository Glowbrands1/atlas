/**
 * The token ladder's contract, enforced.
 *
 * This reads tokens.css and re-derives every ink and line step, so it cannot
 * drift from the stylesheet the way a hand-copied table would. Two properties
 * are checked, and the second is the one no contrast checker will tell you about:
 *
 *   1. Every step clears its threshold — 4.5:1 for text, 3:1 for non-text UI.
 *   2. The ladder stays ORDERED. A "faint" token that outranks a "muted" one
 *      passes every checker and still lies about what matters on the page.
 *
 * Both are verified at --contrast 1 and at the high-contrast setting, because
 * the failure that prompted this test only appeared at high contrast: the
 * multiplier drove all three dark ink steps past their ceiling and flattened
 * three roles into one colour, exactly when a user had asked for more legibility.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cssRaw = readFileSync(fileURLToPath(new URL("../tokens.css", import.meta.url)), "utf8");
// Comments in this file discuss the very things the rules below forbid, so
// declarations are what gets checked — never the prose explaining them.
const css = cssRaw.replace(/\/\*[\s\S]*?\*\//g, "");

const CHROMA_BASE = 0.006;
const HUE_BASE = 40;
// s07: the dark theme has its own generators (a cool navy ground) and is the
// DEFAULT — it applies to every root not stamped data-theme="light".
const DARK_CHROMA_BASE = 0.012;
const DARK_HUE_BASE = 250;
const SURFACE_LIGHT = 0.99;
const SURFACE_DARK = 0.14;
const HIGH_CONTRAST = 1.45;

type Rgb = [number, number, number];

function oklchToSrgb(L: number, C: number, Hdeg: number): Rgb {
  const h = (Hdeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const enc = (u: number) => {
    const v = Math.min(1, Math.max(0, u));
    return v > 0.0031308 ? 1.055 * v ** (1 / 2.4) - 0.055 : 12.92 * v;
  };
  return [
    enc(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    enc(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    enc(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

function contrastRatio(fg: Rgb, bg: Rgb): number {
  const lum = (c: Rgb) => {
    const [r, g, b] = c.map((u) => (u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const a = lum(fg);
  const b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/**
 * Pull a token's delta out of the CSS. Handles both the plain form
 * `calc(l - 0.43 * var(--contrast))` and the ceilinged dark form
 * `calc(l + min(0.70, 0.61 * var(--contrast)))`.
 */
function readDelta(block: string, token: string): { delta: number; cap: number | null } {
  const re = new RegExp(`--${token}:\\s*oklch\\(from var\\(--surface-1\\) calc\\(l ([+-]) ([^)]*(?:\\)[^)]*)?)\\)`);
  const m = block.match(re);
  if (!m) throw new Error(`token --${token} not found in block`);
  const body = m[2];
  const capped = body.match(/min\(\s*([\d.]+)\s*,\s*([\d.]+)\s*\*/);
  if (capped) return { delta: Number(capped[2]), cap: Number(capped[1]) };
  const plain = body.match(/([\d.]+)\s*\*/);
  if (!plain) throw new Error(`could not read delta for --${token}`);
  return { delta: Number(plain[1]), cap: null };
}

// :root down to the first @media is the light theme. The dark theme is the
// LAST `:root:not([data-theme="light"])` block (s07: dark is the default, so
// it is applied unconditionally rather than under a media query or an
// explicit data-theme="dark"); the small OS-dark media block before it only
// sets the generators.
const lightBlock = css.slice(css.indexOf(":root {"), css.indexOf("@media (prefers-color-scheme: dark)"));
const darkBlock = css.slice(
  css.lastIndexOf(':root:not([data-theme="light"])'),
  css.indexOf(':root[data-contrast="high"]')
);

// Ordered loudest first. Text steps need 4.5:1; line-strong is non-text UI at 3:1.
const LADDER = [
  { token: "ink", need: 4.5 },
  { token: "ink-muted", need: 4.5 },
  { token: "ink-faint", need: 4.5 },
  { token: "line-strong", need: 3.0 },
] as const;

describe.each([
  { theme: "light", block: lightBlock, surface: SURFACE_LIGHT, sign: -1, chroma: CHROMA_BASE, hue: HUE_BASE },
  { theme: "dark", block: darkBlock, surface: SURFACE_DARK, sign: +1, chroma: DARK_CHROMA_BASE, hue: DARK_HUE_BASE },
])("$theme theme", ({ block, surface, sign, chroma, hue }) => {
  describe.each([
    { name: "default", contrast: 1 },
    { name: "high contrast", contrast: HIGH_CONTRAST },
  ])("at $name", ({ contrast }) => {
    const bg = oklchToSrgb(surface, chroma, hue);

    const resolved = LADDER.map(({ token, need }) => {
      const { delta, cap } = readDelta(block, token);
      const scaled = cap === null ? delta * contrast : Math.min(cap, delta * contrast);
      const fg = oklchToSrgb(surface + sign * scaled, chroma, hue);
      return { token, need, ratio: contrastRatio(fg, bg) };
    });

    it.each(resolved)("--$token clears $need:1", ({ ratio, need }) => {
      expect(ratio).toBeGreaterThanOrEqual(need);
    });

    it("stays ordered — every step is quieter than the one above it", () => {
      const order = resolved.map((r) => r.ratio);
      const descending = [...order].sort((a, b) => b - a);
      expect(order).toEqual(descending);
      // and no two steps collapse onto the same value, which is what a naive
      // contrast multiplier does at the top of the range
      for (let i = 1; i < order.length; i++) {
        expect(order[i - 1] - order[i]).toBeGreaterThan(0.25);
      }
    });
  });
});

describe("the accent carries readable text", () => {
  // s07. Two accents, two polarities. LIGHT keeps the azure fill at 258deg
  // with a WHITE label. DARK (the default) is pale ice at 220deg - a light
  // colour that reads as text on the near-black ground - so a filled control
  // takes a DARK label (--accent-contrast). The rule is the same in both: the
  // label must clear 4.5:1 on the fill, at rest and on hover, and the fill
  // must clear 3:1 against the page it sits on.
  const ACCENT = [
    {
      theme: "light",
      L: 0.52,
      C: 0.16,
      h: 258,
      hover: 0.46,
      label: [0.99, 0.01, 258],
      bg: [SURFACE_LIGHT, CHROMA_BASE, HUE_BASE],
    },
    {
      theme: "dark",
      L: 0.86,
      C: 0.06,
      h: 220,
      hover: 0.9,
      label: [0.16, 0.02, 250],
      bg: [SURFACE_DARK, DARK_CHROMA_BASE, DARK_HUE_BASE],
    },
  ] as const;
  type Accent = (typeof ACCENT)[number];
  const fill = (a: Accent) => oklchToSrgb(a.L, a.C, a.h);
  const label = (a: Accent) => oklchToSrgb(a.label[0], a.label[1], a.label[2]);

  it.each(ACCENT)("$theme: the label on the accent fill clears 4.5:1", (a) => {
    expect(contrastRatio(label(a), fill(a))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(ACCENT)("$theme: hover keeps the label readable too", (a) => {
    expect(contrastRatio(label(a), oklchToSrgb(a.hover, a.C, a.h))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(ACCENT)("$theme: the fill itself clears 3:1 against the page", (a) => {
    const ground = oklchToSrgb(a.bg[0], a.bg[1], a.bg[2]);
    expect(contrastRatio(fill(a), ground)).toBeGreaterThanOrEqual(3);
  });

  it("hover moves AWAY from the label in both themes - one rule, not two", () => {
    // Light darkens (the label is white); dark lightens (the label is ink).
    for (const a of ACCENT) {
      const towardLabel = Math.sign(a.label[0] - a.L);
      expect(Math.sign(a.hover - a.L)).toBe(-towardLabel);
    }
  });

  it("the values in this test are the values in the stylesheet", () => {
    expect(lightBlock).toContain("--accent: oklch(52% var(--chroma-accent) var(--hue-accent))");
    expect(lightBlock).toContain("--accent-hover: oklch(46% var(--chroma-accent) var(--hue-accent))");
    expect(darkBlock).toContain("--accent: oklch(86% 0.06 220)");
    expect(darkBlock).toContain("--accent-hover: oklch(90% 0.055 220)");
    expect(darkBlock).toContain("--accent-contrast: oklch(16% 0.02 250)");
  });

  it("no accent token is pushed out of sRGB gamut", () => {
    // Driving lightness far enough for text at a given chroma clips toward
    // cyan, which is how accent-ink first came out the wrong colour entirely.
    const inGamut = (L: number, C: number, hue: number) => {
      const h = (hue * Math.PI) / 180;
      const a = C * Math.cos(h);
      const b = C * Math.sin(h);
      const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
      const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
      const s2 = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
      return [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s2,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s2,
        -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s2,
      ].every((v) => v >= -0.001 && v <= 1.001);
    };
    expect(inGamut(0.52, 0.16, 258)).toBe(true); // light accent
    expect(inGamut(0.46, 0.16, 258)).toBe(true); // light hover
    expect(inGamut(0.38, 0.14, 258)).toBe(true); // light accent-ink
    expect(inGamut(0.86, 0.06, 220)).toBe(true); // dark accent
    expect(inGamut(0.9, 0.055, 220)).toBe(true); // dark hover
  });

  it("stays clear of every hue that carries meaning", () => {
    // light: danger 25, warn 75, ok 150. dark: danger 15, warn 85, ok 160.
    // Neither accent may be mistakable for a state.
    const cases = [
      { accent: 258, states: [25, 75, 150] },
      { accent: 220, states: [15, 85, 160] },
    ];
    for (const { accent, states } of cases)
      for (const state of states) {
        const d = Math.min(Math.abs(accent - state), 360 - Math.abs(accent - state));
        expect(d, `accent ${accent} vs state hue ${state}`).toBeGreaterThanOrEqual(50);
      }
  });

  it("--info is an alias of the accent, not a fifth hue", () => {
    expect(css).toMatch(/--info:\s*var\(--accent\)/);
  });
});

describe("the lessons this app already paid for stay encoded", () => {
  it("no blur() or backdrop-filter — they blanked the screen on iOS Safari", () => {
    expect(css).not.toMatch(/backdrop-filter|filter:\s*blur|\bblur\(/);
  });

  it("surfaces are opaque — translucent panels forced whole-page alpha blending", () => {
    const surfaces = css.match(/--surface-[1-5]:[^;]+;/g) ?? [];
    expect(surfaces.length).toBeGreaterThan(0);
    for (const s of surfaces) expect(s).not.toMatch(/\/\s*0?\.\d+\s*\)/);
  });

  it("focus rings use box-shadow, not outline, so they follow border-radius", () => {
    const focus = css.slice(css.indexOf(":focus-visible"));
    expect(focus).toMatch(/box-shadow/);
    expect(focus).toMatch(/outline:\s*none/);
  });

  it("reduced motion keeps the fade and drops only the travel", () => {
    const rm = css.slice(css.indexOf("prefers-reduced-motion"));
    expect(rm).toMatch(/--lift:\s*0px/);
    expect(rm).toMatch(/--slide:\s*0px/);
    // never animation: none — an instant swap loses the causal link
    expect(rm).not.toMatch(/animation:\s*none/);
    expect(rm).not.toMatch(/transition-duration:\s*0s/);
  });
});

/**
 * The status colours, AS TEXT.
 *
 * --accent-ink exists because "a fill colour and a text colour cannot be one
 * value at this chroma". That is just as true of --ok, --warn and --danger,
 * and nothing was checking them: measured on --surface-2 in the light theme
 * they came out at 3.74:1, 2.53:1 and 4.39:1 — every coloured figure on a
 * light page was below 4.5:1. Dark clears 6-10:1, which is why it survived
 * review.
 *
 * --surface-2 is the threshold used here rather than --surface-1, because it
 * is the lightest ground these actually sit on: cards are --surface-2 and
 * every coloured number in the app is inside one.
 */
describe("status colours are readable as text", () => {
  const SURFACE_2_LIGHT = 0.974;
  const SURFACE_2_DARK = 0.165;

  const INK = [
    { token: "ok-ink", light: [0.53, 0.12, 150], dark: [0.78, 0.11, 160] },
    { token: "warn-ink", light: [0.545, 0.115, 75], dark: [0.82, 0.11, 85] },
    { token: "danger-ink", light: [0.56, 0.17, 25], dark: [0.72, 0.14, 15] },
  ] as const;

  it.each(INK)("--$token clears 4.5:1 on a light card", ({ light }) => {
    const bg = oklchToSrgb(SURFACE_2_LIGHT, CHROMA_BASE, HUE_BASE);
    expect(contrastRatio(oklchToSrgb(light[0], light[1], light[2]), bg)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(INK)("--$token clears 4.5:1 on a dark card", ({ dark }) => {
    const bg = oklchToSrgb(SURFACE_2_DARK, DARK_CHROMA_BASE, DARK_HUE_BASE);
    expect(contrastRatio(oklchToSrgb(dark[0], dark[1], dark[2]), bg)).toBeGreaterThanOrEqual(4.5);
  });

  it("every -ink token is declared in both themes", () => {
    for (const { token } of INK) {
      expect(lightBlock, `--${token} missing from the light theme`).toMatch(
        new RegExp(`--${token}:`)
      );
      expect(darkBlock, `--${token} missing from the dark theme`).toMatch(
        new RegExp(`--${token}:`)
      );
    }
  });

  it("the values in this test are the values in the stylesheet", () => {
    // Otherwise this measures numbers that were true when it was written.
    const expected: Record<string, [string, string]> = {
      "ok-ink": ["oklch(53% 0.12 150)", "oklch(78% 0.11 160)"],
      "warn-ink": ["oklch(54.5% 0.115 75)", "oklch(82% 0.11 85)"],
      "danger-ink": ["oklch(56% 0.17 25)", "oklch(72% 0.14 15)"],
    };
    for (const [token, [light, dark]] of Object.entries(expected)) {
      expect(lightBlock).toContain(`--${token}: ${light}`);
      expect(darkBlock).toContain(`--${token}: ${dark}`);
    }
  });

  it("the raw fills stay OUT of text call sites in the rebuilt sheets", () => {
    // The regression this whole block exists to prevent: reaching for --warn
    // because it is the obvious name, on a page nobody looks at in light mode.
    const dir = fileURLToPath(new URL("../", import.meta.url));
    for (const file of ["finances.css", "voice.css", "council.css"]) {
      const sheet = readFileSync(dir + file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      const textUses = sheet.match(/(?<!-)color:\s*var\(--(?:ok|warn|danger)\)/g) ?? [];
      expect(textUses, `${file} uses a status FILL as text`).toEqual([]);
    }
  });
});
