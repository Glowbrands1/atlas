// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Vercel's prebuild runs this suite with NODE_ENV=production, where React has
// no act() and testing-library dies with "React.act is not a function". Pin
// the env BEFORE anything loads react. (Same preamble as ui.test.tsx.)
(process.env as { NODE_ENV?: string }).NODE_ENV = "test";
const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");

import { CONTRAST_STORAGE_KEY, THEME_STORAGE_KEY } from "@/lib/theme";
const { default: ThemeControls } = await import("../theme-controls");

/**
 * The dials, mounted.
 *
 * theme.test.ts proves the pure logic. This proves the WIRING, which is
 * where the two interesting bugs live:
 *
 *   1. Choosing a theme must not clobber the contrast choice. They are one
 *      component and one writer, so a careless implementation reads the
 *      other dial's state from a stale closure and quietly resets it.
 *   2. "System" must REMOVE the attribute. Setting data-theme="system" is
 *      the failure that looks right in the DOM and matches no CSS at all —
 *      tokens.css has no such selector, so the page silently falls back to
 *      the light palette in a dark OS.
 */

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("data-contrast");
  localStorage.clear();
});

beforeEach(() => {
  localStorage.clear();
});

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const root = () => document.documentElement;

describe("what the control shows", () => {
  it("offers both dials, three states each, labelled", () => {
    render(<ThemeControls />);
    for (const n of ["Light", "System", "Dark", "Normal", "High"])
      expect(screen.getAllByRole("button", { name: n }).length).toBeGreaterThan(0);
    // "System" appears in both groups — one per dial, not one shared.
    expect(screen.getAllByRole("button", { name: "System" })).toHaveLength(2);
  });

  it("reads the stored choice back on mount", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    localStorage.setItem(CONTRAST_STORAGE_KEY, "high");
    render(<ThemeControls />);
    expect(screen.getByRole("button", { name: "Dark" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "High" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("shows system for a value it does not recognise", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "ember");
    render(<ThemeControls />);
    const [themeSystem] = screen.getAllByRole("button", { name: "System" });
    expect(themeSystem.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("what a click does", () => {
  it("stamps the attribute, and persists it", () => {
    render(<ThemeControls />);
    press("Dark");
    expect(root().getAttribute("data-theme")).toBe("dark");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");

    press("High");
    expect(root().getAttribute("data-contrast")).toBe("high");
    expect(localStorage.getItem(CONTRAST_STORAGE_KEY)).toBe("high");
  });

  it("choosing a theme leaves the contrast choice alone, and vice versa", () => {
    render(<ThemeControls />);
    press("High");
    press("Light");
    expect(root().getAttribute("data-theme")).toBe("light");
    // The bug this catches: one writer, two dials, stale state.
    expect(root().getAttribute("data-contrast")).toBe("high");
    expect(localStorage.getItem(CONTRAST_STORAGE_KEY)).toBe("high");
  });

  it("system REMOVES data-theme rather than setting it to 'system'", () => {
    render(<ThemeControls />);
    press("Dark");
    expect(root().hasAttribute("data-theme")).toBe(true);
    const [themeSystem] = screen.getAllByRole("button", { name: "System" });
    fireEvent.click(themeSystem);
    expect(root().hasAttribute("data-theme")).toBe(false);
    // It is still a recorded CHOICE, though — otherwise the next load would
    // read nothing and could not tell "system" from "never asked".
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("system");
  });

  it("contrast 'normal' is stamped, because it overrules the OS", () => {
    render(<ThemeControls />);
    press("Normal");
    // NOT removed. tokens.css guards prefers-contrast with
    // :root:not([data-contrast="normal"]), so this attribute is the opt-out.
    expect(root().getAttribute("data-contrast")).toBe("normal");
    const systemButtons = screen.getAllByRole("button", { name: "System" });
    fireEvent.click(systemButtons[1]);
    expect(root().hasAttribute("data-contrast")).toBe(false);
  });

  it("exactly one option per dial is pressed at a time", () => {
    render(<ThemeControls />);
    press("Light");
    press("Dark");
    const pressed = screen
      .getAllByRole("button")
      .filter((b) => b.getAttribute("aria-pressed") === "true")
      .map((b) => b.textContent);
    expect(pressed).toEqual(["Dark", "System"]);
  });
});
