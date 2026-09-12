/**
 * The rules this app paid for, enforced against every stylesheet in the
 * rebuilt layer — not just tokens.css.
 *
 * tokens.contrast.test.ts checks the token FILE. That leaves the much
 * likelier failure unguarded: someone adds a panel next month, reaches for
 * backdrop-filter because it looks good on their laptop, and nothing stops
 * them. The lesson was expensive and it was general, so the check has to be
 * general too. Every file in src/styles is read, and so is the markup of the
 * components drawn on the token layer, because Tailwind spells the same
 * mistakes as class names (backdrop-blur-xl) that no CSS scan would see.
 *
 * WHAT IS DELIBERATELY NOT SCANNED: src/app/globals.css and the pages that
 * use it. That is the a.80 Ember sheet, it violates several of these rules
 * (it animates width on the icon rail, it filters brightness on the voice
 * orb), and it is being retired one route at a time — see REBUILT_ROUTES in
 * src/lib/theme.ts. Pointing the gate at it today would mean either turning
 * the gate off or rewriting fourteen pages in one commit. The gate is
 * pointed at everything NEW instead, so the debt cannot grow while it is
 * being paid down.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const stylesDir = fileURLToPath(new URL("../", import.meta.url));
const srcDir = fileURLToPath(new URL("../../", import.meta.url));

/** Comments discuss the very things these rules forbid. Strip them first. */
const stripCss = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const stripTs = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

const SHEETS = readdirSync(stylesDir)
  .filter((f) => f.endsWith(".css"))
  .map((f) => ({ name: f, css: stripCss(readFileSync(stylesDir + f, "utf8")) }));

/** Components drawn on the token layer — the ones whose classes are ours. */
const REBUILT_COMPONENTS = [
  "components/shell.tsx",
  "components/theme-controls.tsx",
  "components/figure.tsx",
  "components/icons.tsx",
  "app/(hub)/finances/finances-view.tsx",
  // These three were missing, and an audit proved it: pasting
  // `backdrop-blur-xl bg-zinc-900 text-emerald-400` into finances-client.tsx
  // or icons.tsx passed the whole suite. The blur ban had three unguarded
  // doors, which is the same as not having one.
  "app/(hub)/finances/finances-client.tsx",
  "app/(hub)/finances/page.tsx",
  // The settings workspace. Nine rooms drawn on the token layer; every one
  // of them is listed, because a room left off this list is a room where
  // `bg-zinc-900` compiles, ships and passes.
  "app/(hub)/settings/settings-chrome.tsx",
  "app/(hub)/settings/parts.tsx",
  "app/(hub)/settings/overview-view.tsx",
  "app/(hub)/settings/voice/voice-view.tsx",
  "app/(hub)/settings/voice/engine-card.tsx",
  "app/(hub)/settings/voice/account-card.tsx",
  "app/(hub)/settings/voice/makeup-card.tsx",
  "app/(hub)/settings/voice/lab-card.tsx",
  "app/(hub)/settings/voice/calls-card.tsx",
  "app/(hub)/settings/brains/brains-view.tsx",
  "app/(hub)/settings/knowledge/knowledge-view.tsx",
  "app/(hub)/settings/money/money-view.tsx",
  "app/(hub)/settings/integrations/integrations-view.tsx",
  "app/(hub)/settings/devices/devices-view.tsx",
  "app/(hub)/settings/security/security-view.tsx",
  "app/(hub)/settings/appearance/appearance-view.tsx",
];

const MARKUP = REBUILT_COMPONENTS.map((rel) => ({
  name: rel,
  src: stripTs(readFileSync(srcDir + rel, "utf8")),
}));

const CEILING_MS = 300;

/**
 * The one duration in the codebase above the ceiling, listed rather than
 * hidden.
 *
 * tokens.css states "Ceiling is 300ms" in its own comment and then defines
 * --dur-route: 320ms twenty lines later. That is the file disagreeing with
 * itself, and it was found by pointing this gate at it rather than by
 * reading it. It is recorded here instead of quietly corrected, because the
 * palette and the motion scale were measured and a measured value is not
 * something to round off in passing — the Owner decides whether the route
 * cross-fade is the deliberate exception to a rule about component motion,
 * or a typo.
 *
 * Nothing reads --dur-route today: no View Transition is wired up, so the
 * value is unobservable either way. The moment one is, this stops being
 * theoretical.
 */
const CEILING_EXCEPTIONS = new Map([[320, "--dur-route in tokens.css"]]);

it("the ceiling exception list has not grown, and is still needed", () => {
  // An allowlist that can be appended to is not a rule. One entry, named.
  expect([...CEILING_EXCEPTIONS.values()]).toEqual(["--dur-route in tokens.css"]);
  // ...and it must still correspond to something real. Asserting a constant
  // against itself is a test that passes after the thing it excuses is gone,
  // quietly keeping a hole open for the next value that wants one.
  const tokens = SHEETS.find((s) => s.name === "tokens.css")?.css ?? "";
  expect(tokens).toMatch(/--dur-route:\s*320ms/);
});

it("the keyframe scanner actually finds keyframes, and reads indented ones", () => {
  // The guarantee that used to live inside the per-sheet test, where it fired
  // on the sheets that correctly have none. Includes a positive control for
  // the two formattings the old regex silently skipped.
  const all = SHEETS.map((s) => s.css).join("\n");
  expect(/@keyframes/.test(all)).toBe(true);

  const awkward = `@keyframes sneaky {
    from { width: 0; opacity: 0; }
    to { width: 100%; opacity: 1; }
  }`;
  const blocks: string[] = [];
  const re = /@keyframes[^{]*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(awkward))) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < awkward.length && depth > 0; i++) {
      if (awkward[i] === "{") depth++;
      else if (awkward[i] === "}") depth--;
    }
    blocks.push(awkward.slice(m.index, i));
  }
  expect(blocks).toHaveLength(1);
  const body = blocks[0].slice(blocks[0].indexOf("{") + 1);
  const props = [...body.matchAll(/(?:^|[{;\s])([a-z-]+)\s*:/g)].map((x) => x[1]);
  // The old scanner saw NOTHING here — indented brace, properties mid-line.
  expect(props).toContain("width");
});

it("the scan actually found the files it claims to check", () => {
  // A rule that silently checks nothing passes forever. Pin the floor.
  expect(SHEETS.map((s) => s.name).sort()).toEqual(
    expect.arrayContaining(["app.css", "settings.css", "shell.css", "tokens.css"])
  );
  expect(MARKUP).toHaveLength(REBUILT_COMPONENTS.length);
  for (const m of MARKUP) expect(m.src.length).toBeGreaterThan(100);
});

describe.each(SHEETS)("$name", ({ name, css }) => {
  it("has no blur() and no backdrop-filter", () => {
    // Both halves of the iOS Safari blanking bug. backdrop-filter also
    // re-reads the live backdrop every frame and cannot cache while anything
    // behind it moves.
    expect(css).not.toMatch(/backdrop-filter/);
    expect(css).not.toMatch(/filter:\s*[^;]*blur\(/);
  });

  it("never transitions a layout property", () => {
    // width/height/top/left force layout on every frame. The measured case
    // in this app was 60% CPU, and 6% once it became a transform.
    const transitions = css.match(/transition(?:-property)?:[^;}]+/g) ?? [];
    for (const t of transitions) {
      expect(t).not.toMatch(/\b(width|height|top|left|right|bottom|margin|padding)\b/);
      // "transition: all" is the same bug written shorter — it includes
      // every layout property the element happens to have.
      expect(t).not.toMatch(/(^|[\s:,])all([\s,]|$)/);
    }
  });

  it("only animates transform and opacity in keyframes", () => {
    /*
     * Both halves of this were formatting-dependent and an audit walked
     * through them: the block regex required the closing brace at column 0,
     * so indenting it hid the whole keyframe, and the property regex
     * required a property at line start, so `from { width: 0; opacity: 0 }`
     * on one line declared nothing. It held only because everything in this
     * repo happens to be prettier-formatted.
     *
     * Braces are matched by counting instead, and properties are read
     * anywhere in the block.
     */
    const blocks: string[] = [];
    const re = /@keyframes[^{]*\{/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(css))) {
      let depth = 1;
      let i = m.index + m[0].length;
      for (; i < css.length && depth > 0; i++) {
        if (css[i] === "{") depth++;
        else if (css[i] === "}") depth--;
      }
      blocks.push(css.slice(m.index, i));
    }
    // No assertion that blocks were FOUND here: app.css and tokens.css
    // legitimately declare no keyframes. That the scanner works at all is
    // proved once, suite-wide, below.
    for (const block of blocks) {
      const body = block.slice(block.indexOf("{") + 1);
      const props = [...body.matchAll(/(?:^|[{;\s])([a-z-]+)\s*:/g)].map((x) => x[1]);
      for (const p of props) expect(["transform", "opacity"]).toContain(p);
    }
  });

  it("never starts a scale at 0 — it reads as a glitch, not an entrance", () => {
    expect(css).not.toMatch(/scale\(\s*0\s*[,)]/);
    expect(css).not.toMatch(/scale3d\(\s*0\s*,/);
  });

  it("never uses ease-in — it starts slow, which reads as lag", () => {
    // ease-in-out and --ease-in-out are fine; the bare timing function is not.
    expect(css).not.toMatch(/:\s*ease-in\s*[;,)]/);
    expect(css).not.toMatch(/\bease-in\b(?!-out)(?![-a-z])/);
  });

  it("stays under the 300ms ceiling for every literal duration", () => {
    const ms = [...css.matchAll(/(\d+(?:\.\d+)?)ms/g)]
      .map((m) => Number(m[1]))
      .filter((v) => !CEILING_EXCEPTIONS.has(v));
    for (const v of ms) expect(v).toBeLessThanOrEqual(CEILING_MS);
    const s = [...css.matchAll(/(?<![\w.-])(\d+(?:\.\d+)?)s(?![\w-])/g)].map((m) => Number(m[1]));
    for (const v of s) expect(v).toBeLessThanOrEqual(CEILING_MS / 1000);
  });

  it("takes its durations and easings from tokens, not from taste", () => {
    /*
     * This used to open with `if (!/--dur-|--ease-/.test(css)) return;`,
     * which exempted a stylesheet from the rule precisely when it used no
     * tokens at all — so a new sheet containing nothing but
     * `transition: opacity 250ms ease-out` passed. It also threw instead of
     * expecting, so it contained zero assertions and reported as passing
     * whatever happened.
     *
     * tokens.css is the one file allowed literals: it is where the scale is
     * DEFINED. Everywhere else a literal duration is the same decision made
     * a second time, in a place nobody will look when the scale changes.
     */
    if (name === "tokens.css") return; // the file that DEFINES the scale
    const literals = [
      ...css.matchAll(/(?:transition|animation)(?:-duration)?:[^;}]*?(\d+(?:\.\d+)?m?s)/g),
    ].map((m) => m[0].trim());
    expect(literals).toEqual([]);
  });
});

describe.each(MARKUP)("$name markup", ({ src }) => {
  it("carries no Tailwind blur class", () => {
    // The five backdrop-blur-xl surfaces in the old shell were the whole
    // reason this rule exists. They are class names, so only a markup scan
    // catches them coming back.
    expect(src).not.toMatch(/\bbackdrop-blur/);
    expect(src).not.toMatch(/\bblur-(?:sm|md|lg|xl|2xl|3xl|\[)/);
  });

  it("carries no Tailwind colour class — rebuilt surfaces use tokens", () => {
    // bg-zinc-900 is a COLOUR, not a role, and it cannot follow a theme.
    // This is the rule that keeps the light theme from silently rotting.
    expect(src).not.toMatch(/\b(?:bg|text|border|ring|from|to|via)-(?:zinc|emerald|sky|violet|amber|rose|teal|fuchsia|orange|cyan|lime|indigo|red|green|blue)-\d{2,3}\b/);
  });

  it("never animates a layout property from an inline style", () => {
    expect(src).not.toMatch(/transition:\s*["'`][^"'`]*\b(width|height|top|left)\b/);
  });
});

/**
 * The stylesheet half of rule 7 (see components/figure.tsx and its test).
 *
 * figure.test.tsx proves the COMPONENT never renders a value that was not
 * true. That leaves the other way to break the rule: writing a keyframe that
 * animates something other than opacity, or dropping tabular figures, which
 * no component test would notice. Kept here rather than beside the component
 * because jsdom's import.meta.url is an http URL and cannot open a file.
 */
describe("the figure cross-fade, in CSS", () => {
  const css = SHEETS.find((s) => s.name === "finances.css")?.css ?? "";

  it("finances.css was found", () => {
    expect(css.length).toBeGreaterThan(100);
  });

  it("figure-in and figure-out fade, and touch nothing else", () => {
    for (const name of ["figure-in", "figure-out"]) {
      const block = new RegExp(`@keyframes ${name}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(css);
      expect(block, `@keyframes ${name} missing`).not.toBeNull();
      const props = [...(block?.[1] ?? "").matchAll(/^\s*([a-z-]+)\s*:/gm)].map((m) => m[1]);
      expect(new Set(props)).toEqual(new Set(["opacity"]));
    }
  });

  it("the figure is tabular — rule 9, on the element whose job IS a number", () => {
    expect(/\.figure\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(
      /font-variant-numeric:\s*tabular-nums/
    );
  });

  it("the outgoing copy cannot affect layout while it fades", () => {
    expect(/\.figure-out\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(/position:\s*absolute/);
  });

  it("every amount column is tabular and right-aligned", () => {
    for (const cls of ["fin-amount", "fin-gain", "fin-bar-amount", "fin-account-amount"]) {
      const rule = new RegExp(`\\.${cls}\\s*\\{([^}]*)\\}`).exec(css);
      expect(rule, `.${cls} missing`).not.toBeNull();
      expect(rule?.[1]).toMatch(/font-variant-numeric:\s*tabular-nums/);
    }
  });

  it("a pending row changes opacity and NOTHING that could move it", () => {
    // Rule 8. A transition on transform, margin or height here would mean a
    // row that shifts as it settles, and the reader loses the row they were
    // reading. Only opacity is allowed to change.
    const rule = /\.fin-row\s*\{([^}]*)\}/.exec(css);
    expect(rule?.[1]).toMatch(/transition:\s*opacity/);
    expect(rule?.[1]).not.toMatch(/transform|margin|height|top|left/);

    const pending = /\.fin-row\[data-pending="true"\]\s*\{([^}]*)\}/.exec(css);
    expect(pending?.[1]).toMatch(/opacity:\s*0?\.6/);
    expect(pending?.[1]).not.toMatch(/transform|margin|height|top|left|position/);
  });

  it("a failed row carries a signal that is not colour", () => {
    // --danger alone fails for a colour-blind reader and on a greyscale
    // print. The left rule is a shape, and it survives both.
    const failed = /\.fin-row\[data-failed="true"\]\s*\{([^}]*)\}/.exec(css);
    expect(failed?.[1]).toMatch(/box-shadow:\s*inset/);
  });

  it("the bar fill is never animated and never sized from an inherited variable", () => {
    // A custom property on an ancestor inherits to every descendant, so one
    // change restyles the whole subtree. The width is an inline style on the
    // fill element itself; the sheet must not reintroduce a var.
    const fill = /\.fin-bar-fill\s*\{([^}]*)\}/.exec(css);
    expect(fill?.[1]).not.toMatch(/animation|transition/);
    expect(fill?.[1]).not.toMatch(/width:\s*var\(/);
  });
});
