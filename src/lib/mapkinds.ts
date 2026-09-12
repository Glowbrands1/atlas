import type { NodeKind } from "./systemmap";

/**
 * a.60, item E4 - what each kind of node on the System map looks like.
 *
 * Lifted out of the page for two reasons. The palette can now be measured by
 * a test (see contrast.test.ts), and - the part that matters more - every
 * kind now carries a NON-COLOUR cue.
 *
 * E4 was filed as "the legend encodes 9 categories by colour alone". Reading
 * the page first, the way a.54's dialog-versus-dock mistake taught: the
 * legend is fine. Every swatch already sits next to its word. It is the MAP
 * that encodes kind by colour alone - a node's only tell is the hue of its
 * border and its accent bar, so a reader who cannot separate the teal from
 * the green can read the legend perfectly and still not know which kind any
 * box in front of them is. WCAG 1.4.1 is about the information, not the key.
 *
 * So each kind gets a distinct dash pattern on the accent bar it already
 * had, the legend swatch shows the same pattern, and every node carries an
 * SVG title naming its kind in words.
 *
 * One measured change: group's border was #52525b, which is 2.57:1 against
 * the page background - under the 3:1 that WCAG 1.4.11 asks of a boundary
 * that carries meaning, and group is the largest, most structural box on the
 * map. It is now #a1a1aa, which measures 7.76:1 and stays distinct from
 * lib's #71717a.
 */

/** The page behind the map. Everything here is measured against it. */
export const MAP_BACKGROUND = "#09090b";

export interface KindStyle {
  fill: string;
  stroke: string;
  text: string;
  /** The kind in plain words, for the legend and the node title. */
  word: string;
  /**
   * SVG stroke-dasharray for the accent bar, so kind survives being
   * printed in black and white or read by someone who does not see the hue.
   * Empty string means one unbroken bar.
   */
  pattern: string;
}

export const KIND: Record<NodeKind, KindStyle> = {
  root: { fill: "#064e3b", stroke: "#34d399", text: "#d1fae5", word: "ATLAS", pattern: "" },
  group: { fill: "#18181b", stroke: "#a1a1aa", text: "#e4e4e7", word: "area", pattern: "15 4" },
  service: { fill: "#0c2a3e", stroke: "#38bdf8", text: "#bae6fd", word: "outside service", pattern: "9 4" },
  model: { fill: "#2a1e42", stroke: "#a78bfa", text: "#ddd6fe", word: "AI model", pattern: "12 4 4 4" },
  store: { fill: "#0d2f2c", stroke: "#2dd4bf", text: "#99f6e4", word: "data", pattern: "4 4 12 4" },
  page: { fill: "#0e2a20", stroke: "#34d399", text: "#a7f3d0", word: "screen", pattern: "5 3" },
  route: { fill: "#332208", stroke: "#fbbf24", text: "#fde68a", word: "endpoint", pattern: "2 3" },
  lib: { fill: "#1c1c20", stroke: "#71717a", text: "#d4d4d8", word: "code", pattern: "7 7" },
  guard: { fill: "#331520", stroke: "#fb7185", text: "#fecdd3", word: "guard", pattern: "3 3 3 9" },
  device: { fill: "#33210c", stroke: "#fb923c", text: "#fed7aa", word: "device", pattern: "10 3 3 3" },
};

export const KIND_ORDER = Object.keys(KIND) as NodeKind[];
