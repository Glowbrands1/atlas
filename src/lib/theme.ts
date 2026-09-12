/**
 * Theme and contrast, as data.
 *
 * tokens.css already generates the whole palette from three variables. The
 * only thing missing was a way for the Owner to CHOOSE, so this file owns the two
 * choices and nothing else: which value goes in `data-theme`, which goes in
 * `data-contrast`, and what an unrecognised stored value falls back to.
 *
 * THE THIRD STATE IS NOT DECORATION. Both attributes have three meaningful
 * states, and the middle one is the absence of the attribute:
 *
 *   data-theme    "dark" / "light" / absent -> follow prefers-color-scheme
 *   data-contrast "high" / "normal" / absent -> follow prefers-contrast
 *
 * "normal" is not the same as absent. tokens.css guards its OS rule with
 * `:root:not([data-contrast="normal"])`, so stamping "normal" is how a user
 * says "I know the OS asked for more contrast; I want the designed one".
 * Writing absent where "normal" belongs silently ignores the choice.
 *
 * Pure, no imports, no DOM: the boot script below is a string for the same
 * reason the rest is data - so the pre-paint inline script and the React
 * toggle read from ONE definition and cannot drift into disagreeing about
 * which key holds what.
 */

export type ThemeChoice = "light" | "dark" | "system";
export type ContrastChoice = "normal" | "high" | "system";

export const THEME_STORAGE_KEY = "atlas.theme";
export const CONTRAST_STORAGE_KEY = "atlas.contrast";

/** Order is the order they appear in the segmented control: system in the middle. */
export const THEME_CHOICES: readonly ThemeChoice[] = ["light", "system", "dark"];
export const CONTRAST_CHOICES: readonly ContrastChoice[] = ["normal", "system", "high"];

export const THEME_LABELS: Record<ThemeChoice, string> = {
  light: "Light",
  system: "System",
  dark: "Dark",
};

export const CONTRAST_LABELS: Record<ContrastChoice, string> = {
  normal: "Normal",
  system: "System",
  high: "High",
};

export function isThemeChoice(value: unknown): value is ThemeChoice {
  return typeof value === "string" && (THEME_CHOICES as readonly string[]).includes(value);
}

export function isContrastChoice(value: unknown): value is ContrastChoice {
  return typeof value === "string" && (CONTRAST_CHOICES as readonly string[]).includes(value);
}

/** Anything unreadable — absent, corrupt, from an older build — means "system". */
export function readThemeChoice(raw: string | null | undefined): ThemeChoice {
  return isThemeChoice(raw) ? raw : "system";
}

export function readContrastChoice(raw: string | null | undefined): ContrastChoice {
  return isContrastChoice(raw) ? raw : "system";
}

/** The value for `data-theme`, or null when the attribute must be REMOVED. */
export function themeAttr(choice: ThemeChoice): "light" | "dark" | null {
  return choice === "system" ? null : choice;
}

/** The value for `data-contrast`, or null when the attribute must be REMOVED. */
export function contrastAttr(choice: ContrastChoice): "normal" | "high" | null {
  return choice === "system" ? null : choice;
}

/**
 * Stamp both attributes on an element. Separated from React so the toggle,
 * the boot script and the tests all take the same path.
 */
export function applyThemeAttrs(
  root: { setAttribute(k: string, v: string): void; removeAttribute(k: string): void },
  theme: ThemeChoice,
  contrast: ContrastChoice
): void {
  const t = themeAttr(theme);
  if (t) root.setAttribute("data-theme", t);
  else root.removeAttribute("data-theme");

  const c = contrastAttr(contrast);
  if (c) root.setAttribute("data-contrast", c);
  else root.removeAttribute("data-contrast");
}

/**
 * The pre-paint script. It runs in <head>, before the first frame, because
 * the alternative is a flash of the wrong theme on every cold load — and a
 * flash is not a cosmetic problem here: --contrast changes every ink step,
 * so the flash is a page of unreadable text, briefly.
 *
 * Deliberately tiny and dependency-free: it is inlined into the document,
 * so every byte is on the critical path, and it must not throw in a browser
 * with localStorage disabled (Safari private browsing throws on read).
 */
export const THEME_BOOT_SCRIPT = `(function(){try{var d=document.documentElement,
t=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)}),
c=localStorage.getItem(${JSON.stringify(CONTRAST_STORAGE_KEY)});
if(t==="light"||t==="dark")d.setAttribute("data-theme",t);else d.removeAttribute("data-theme");
if(c==="high"||c==="normal")d.setAttribute("data-contrast",c);else d.removeAttribute("data-contrast");
}catch(e){}})();`;

/**
 * Routes rebuilt on the token layer — that is, routes that own their styling
 * through semantic CSS rather than through Tailwind colour utilities.
 *
 * THIS NO LONGER GATES THE THEME. It used to: everything outside this list
 * carried the a.80 "Ember" palette as literal classes — bg-zinc-900,
 * text-zinc-100 — which are dark COLOURS, not roles, so the shell pinned the
 * dark ground under them rather than show dark text on a dark card. The
 * honest version of a page that could not follow the theme.
 *
 * The cost was that light mode reached two routes out of twenty. The toggle
 * worked, the sidebar went light, and every page stayed black — which reads
 * as a broken setting rather than as a deliberate limit, and it was reported
 * as one.
 *
 * globals.css now defines the light half of the Ember palette, so those same
 * utility classes resolve to light values under a light theme and every route
 * follows the toggle. What is left here is what the name says: which routes
 * have been rebuilt. It still decides whether the shell supplies a generic
 * ground, and it is still the checklist for the rebuild — it is just no
 * longer the reason a page is dark.
 */
export const REBUILT_ROUTES: readonly string[] = ["/finances", "/settings"];

export function isRebuilt(pathname: string): boolean {
  return REBUILT_ROUTES.some((r) => pathname === r || pathname.startsWith(r + "/"));
}
