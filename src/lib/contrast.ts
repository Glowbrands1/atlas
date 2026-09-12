/**
 * a.60, item E4 - WCAG 2.1 contrast, measured rather than eyeballed.
 *
 * rate-s43 scored accessibility 3/10 and a.54 raised it by fixing keyboard
 * and screen-reader gaps. Two items stayed open because nobody had MEASURED
 * anything: contrast, and the System map legend. This is the measuring
 * instrument, and it lives in the test suite so the numbers are re-checked
 * on every build rather than in one audit that goes stale.
 *
 * The formula is WCAG 2.1's, not an approximation: sRGB channels linearised
 * with the 0.03928 / 12.92 piecewise curve, weighted 0.2126 / 0.7152 /
 * 0.0722, ratio taken as (lighter + 0.05) / (darker + 0.05).
 */

/** Text must clear this against its background. WCAG 1.4.3, normal size. */
export const AA_TEXT = 4.5;
/** Large text (18.66px bold or 24px) may stop here. WCAG 1.4.3. */
export const AA_LARGE_TEXT = 3;
/**
 * Borders, icons and other non-text things that carry meaning must clear
 * this against what is behind them. WCAG 1.4.11 - the one the System map
 * turned out to fail.
 */
export const AA_NON_TEXT = 3;

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** Accepts #rgb and #rrggbb, with or without the hash. Throws on anything else. */
export function hexToRgb(hex: string): Rgb {
  const raw = hex.trim().replace(/^#/, "");
  const full =
    raw.length === 3
      ? raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2]
      : raw;
  if (!/^[0-9a-fA-F]{6}$/.test(full))
    throw new Error("not a hex colour: " + hex);
  const n = parseInt(full, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Always >= 1, and the order of the two colours never matters. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

export function meets(a: string, b: string, threshold: number): boolean {
  return contrastRatio(a, b) >= threshold;
}

/* ────────────────────────────────────────────────────────────────────
   OKLCH, so the TOKEN layer can be measured too.

   Everything above takes hex, which was enough while the only palette in
   the app was the Ember @theme block. It is not enough any more: the token
   layer writes `oklch(99% var(--chroma-base) var(--hue-base))` and derives
   every ink and line from it with relative colour syntax, and none of it
   had a number attached to it anywhere. The light theme shipped unmeasured
   for the same reason the caption greys once did — nobody could measure it
   without this.
   ──────────────────────────────────────────────────────────────────── */

export interface Oklch {
  /** 0-1, not a percentage. */
  L: number;
  C: number;
  /** Degrees. */
  h: number;
}

const linToSrgb = (c: number): number =>
  c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;

/**
 * OKLCH to hex, clamped into sRGB.
 *
 * Clamping is a real loss of information and is silent, which is why
 * `oklchInGamut` exists next to this rather than inside it: a caller that
 * cares whether a colour survived the trip has to ask.
 */
export function oklchToHex({ L, C, h }: Oklch): string {
  return (
    "#" +
    oklchToLinearRgb({ L, C, h })
      .map((v) =>
        Math.round(Math.min(1, Math.max(0, linToSrgb(v))) * 255)
          .toString(16)
          .padStart(2, "0")
      )
      .join("")
  );
}

/** Linear-light sRGB, UNCLAMPED — negative or >1 means outside the gamut. */
function oklchToLinearRgb({ L, C, h }: Oklch): [number, number, number] {
  const hr = (h * Math.PI) / 180;
  const a = C * Math.cos(hr);
  const b = C * Math.sin(hr);
  const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
  const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
  const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/**
 * Whether this OKLCH triple is actually representable in sRGB.
 *
 * The reason this is exported: the first draft of the light palette
 * multiplied chroma to keep the hues vivid at low lightness, left the gamut,
 * and every channel clipped to zero. amber-300 came out #360000 — a colour
 * with no amber in it — and nothing complained, because clipping is what
 * `oklchToHex` does rather than what it reports.
 */
export function oklchInGamut(c: Oklch): boolean {
  return oklchToLinearRgb(c).every((v) => v >= -0.0001 && v <= 1.0001);
}
