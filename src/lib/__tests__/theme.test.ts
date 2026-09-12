import { describe, it, expect } from "vitest";
import {
  CONTRAST_CHOICES,
  CONTRAST_STORAGE_KEY,
  REBUILT_ROUTES,
  THEME_BOOT_SCRIPT,
  THEME_CHOICES,
  THEME_STORAGE_KEY,
  applyThemeAttrs,
  contrastAttr,
  isContrastChoice,
  isRebuilt,
  isThemeChoice,
  readContrastChoice,
  readThemeChoice,
  themeAttr,
} from "../theme";

/**
 * The theme contract, pinned.
 *
 * The bug this suite exists to prevent is the quiet one: writing
 * data-contrast="normal" as the empty state. tokens.css guards its OS rule
 * with :root:not([data-contrast="normal"]), so "normal" is an OPT-OUT that
 * beats prefers-contrast. Use it as the default and every user who asked
 * their OS for more contrast silently stops getting it, with no error, no
 * failing gate and nothing on screen to explain it.
 */

/** A DOM-free stand-in, so this suite keeps the node environment. */
function fakeRoot() {
  const attrs = new Map<string, string>();
  return {
    attrs,
    setAttribute(k: string, v: string) {
      attrs.set(k, v);
    },
    removeAttribute(k: string) {
      attrs.delete(k);
    },
  };
}

describe("choice parsing — anything unreadable means system", () => {
  it("accepts every declared choice and nothing else", () => {
    for (const c of THEME_CHOICES) expect(isThemeChoice(c)).toBe(true);
    for (const c of CONTRAST_CHOICES) expect(isContrastChoice(c)).toBe(true);
    expect(isThemeChoice("ember")).toBe(false);
    expect(isThemeChoice(null)).toBe(false);
    expect(isThemeChoice(undefined)).toBe(false);
    expect(isThemeChoice(1)).toBe(false);
    expect(isContrastChoice("higher")).toBe(false);
  });

  it("falls back to system for absent, corrupt and stale values", () => {
    expect(readThemeChoice(null)).toBe("system");
    expect(readThemeChoice(undefined)).toBe("system");
    expect(readThemeChoice("")).toBe("system");
    expect(readThemeChoice("auto")).toBe("system"); // a plausible name from another app
    expect(readThemeChoice("dark")).toBe("dark");
    expect(readContrastChoice(null)).toBe("system");
    expect(readContrastChoice("more")).toBe("system");
    expect(readContrastChoice("high")).toBe("high");
    expect(readContrastChoice("normal")).toBe("normal");
  });

  it("system is the middle option, so the control reads light→dark", () => {
    expect(THEME_CHOICES).toEqual(["light", "system", "dark"]);
    expect(CONTRAST_CHOICES).toEqual(["normal", "system", "high"]);
  });
});

describe("attributes — system means ABSENT, not a value", () => {
  it("theme stamps only an explicit choice", () => {
    expect(themeAttr("light")).toBe("light");
    expect(themeAttr("dark")).toBe("dark");
    expect(themeAttr("system")).toBeNull();
  });

  it('contrast keeps "normal" as a real opt-out, distinct from system', () => {
    expect(contrastAttr("high")).toBe("high");
    // Not null. tokens.css reads this to overrule prefers-contrast: more.
    expect(contrastAttr("normal")).toBe("normal");
    expect(contrastAttr("system")).toBeNull();
  });
});

describe("applyThemeAttrs", () => {
  it("stamps explicit choices", () => {
    const root = fakeRoot();
    applyThemeAttrs(root, "dark", "high");
    expect(root.attrs.get("data-theme")).toBe("dark");
    expect(root.attrs.get("data-contrast")).toBe("high");
  });

  it("REMOVES the attribute when the choice returns to system", () => {
    const root = fakeRoot();
    applyThemeAttrs(root, "light", "normal");
    applyThemeAttrs(root, "system", "system");
    expect(root.attrs.has("data-theme")).toBe(false);
    expect(root.attrs.has("data-contrast")).toBe(false);
  });

  it("the two dials are independent", () => {
    const root = fakeRoot();
    applyThemeAttrs(root, "system", "high");
    expect(root.attrs.has("data-theme")).toBe(false);
    expect(root.attrs.get("data-contrast")).toBe("high");
  });
});

describe("the pre-paint boot script", () => {
  it("reads the same two keys the toggle writes", () => {
    expect(THEME_BOOT_SCRIPT).toContain(JSON.stringify(THEME_STORAGE_KEY));
    expect(THEME_BOOT_SCRIPT).toContain(JSON.stringify(CONTRAST_STORAGE_KEY));
  });

  it("cannot throw where localStorage does — Safari private browsing", () => {
    expect(THEME_BOOT_SCRIPT).toMatch(/try\{/);
    expect(THEME_BOOT_SCRIPT).toMatch(/catch\(e\)\{\}/);
  });

  it("removes rather than stamps when the value is not an explicit choice", () => {
    expect(THEME_BOOT_SCRIPT).toContain('removeAttribute("data-theme")');
    expect(THEME_BOOT_SCRIPT).toContain('removeAttribute("data-contrast")');
  });

  it("actually produces the same attributes applyThemeAttrs would", () => {
    // Run the real script text against a stub window, so the inline copy and
    // the React path are verified to agree rather than assumed to.
    const run = (stored: Record<string, string>) => {
      const root = fakeRoot();
      const document = { documentElement: root };
      const localStorage = { getItem: (k: string) => stored[k] ?? null };
      new Function("document", "localStorage", THEME_BOOT_SCRIPT)(document, localStorage);
      return root.attrs;
    };

    const cases = [
      { stored: {}, theme: "system", contrast: "system" },
      { stored: { [THEME_STORAGE_KEY]: "dark" }, theme: "dark", contrast: "system" },
      { stored: { [THEME_STORAGE_KEY]: "light", [CONTRAST_STORAGE_KEY]: "high" }, theme: "light", contrast: "high" },
      { stored: { [CONTRAST_STORAGE_KEY]: "normal" }, theme: "system", contrast: "normal" },
      { stored: { [THEME_STORAGE_KEY]: "ember" }, theme: "system", contrast: "system" },
    ] as const;

    for (const c of cases) {
      const fromScript = run(c.stored);
      const expected = fakeRoot();
      applyThemeAttrs(expected, c.theme, c.contrast);
      expect([...fromScript.entries()].sort()).toEqual([...expected.attrs.entries()].sort());
    }
  });
});

describe("the legacy well", () => {
  it("knows which routes are drawn on the token layer", () => {
    expect(isRebuilt("/finances")).toBe(true);
    expect(isRebuilt("/finances/2026-08")).toBe(true);
    // The settings workspace and every room inside it. /settings was on the
    // "still legacy" side of this assertion until the rebuild; the entry it
    // was standing in for is /system, which still is.
    expect(isRebuilt("/settings")).toBe(true);
    expect(isRebuilt("/settings/voice")).toBe(true);
    expect(isRebuilt("/")).toBe(false);
    expect(isRebuilt("/system")).toBe(false);
  });

  it("does not match a route that merely starts with the same letters", () => {
    // "/financesX" is a different route; a bare startsWith would claim it.
    expect(isRebuilt("/financesomething")).toBe(false);
  });

  it("every listed route is absolute, so the check cannot be fooled", () => {
    for (const r of REBUILT_ROUTES) expect(r.startsWith("/")).toBe(true);
  });
});
