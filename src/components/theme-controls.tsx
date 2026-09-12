"use client";

import { useSyncExternalStore } from "react";
import {
  CONTRAST_CHOICES,
  CONTRAST_LABELS,
  CONTRAST_STORAGE_KEY,
  THEME_CHOICES,
  THEME_LABELS,
  THEME_STORAGE_KEY,
  applyThemeAttrs,
  readContrastChoice,
  readThemeChoice,
  type ContrastChoice,
  type ThemeChoice,
} from "@/lib/theme";

/**
 * The two dials.
 *
 * The attributes are already correct before this mounts — THEME_BOOT_SCRIPT
 * stamps them in <head>, pre-paint. This component only shows which one is
 * on and writes the next choice.
 *
 * localStorage is an EXTERNAL STORE, so it is read through
 * useSyncExternalStore rather than copied into state by a mount effect. The
 * effect version works and has two faults this does not: it renders one
 * frame showing the wrong answer before correcting itself, and it makes each
 * tab's copy diverge the moment another tab changes the theme. The
 * server/hydration snapshot is "system", which is exactly what the markup
 * must say when there is no storage to read yet.
 *
 * Both dials are three-state and the middle state is "system". Contrast's
 * "normal" is NOT the same as system: tokens.css lets an explicit "normal"
 * overrule prefers-contrast, which is a real thing to want and a real thing
 * to be unable to say if the control only offers on/off.
 */

const listeners = new Set<() => void>();

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  // "storage" only fires in OTHER tabs, which is precisely the case the
  // local listener set cannot cover.
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    // Safari private browsing throws on read; "no stored choice" is correct.
    return null;
  }
}

// Snapshots must be referentially stable across calls or React re-renders
// forever. Both of these return one of a fixed set of string literals.
const themeSnapshot = () => readThemeChoice(readRaw(THEME_STORAGE_KEY));
const contrastSnapshot = () => readContrastChoice(readRaw(CONTRAST_STORAGE_KEY));
const systemTheme = (): ThemeChoice => "system";
const systemContrast = (): ContrastChoice => "system";

export default function ThemeControls({ compact = false }: { compact?: boolean }) {
  const theme = useSyncExternalStore(subscribe, themeSnapshot, systemTheme);
  const contrast = useSyncExternalStore(subscribe, contrastSnapshot, systemContrast);

  function choose(next: ThemeChoice, nextContrast: ContrastChoice) {
    applyThemeAttrs(document.documentElement, next, nextContrast);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
      localStorage.setItem(CONTRAST_STORAGE_KEY, nextContrast);
    } catch {
      /* The choice still applies to this session; it just will not persist. */
    }
    for (const l of listeners) l();
  }

  return (
    <div className={compact ? "shell-dials shell-dials--compact" : "shell-dials"}>
      <div className="seg-row">
        <span className="seg-label" id="theme-dial-label">
          Theme
        </span>
        <div className="seg" role="group" aria-labelledby="theme-dial-label">
          {THEME_CHOICES.map((c) => (
            <button
              key={c}
              type="button"
              // aria-pressed, not aria-current: these are settings, not links.
              aria-pressed={theme === c}
              onClick={() => choose(c, contrast)}
            >
              {THEME_LABELS[c]}
            </button>
          ))}
        </div>
      </div>
      <div className="seg-row">
        <span className="seg-label" id="contrast-dial-label">
          Contrast
        </span>
        <div className="seg" role="group" aria-labelledby="contrast-dial-label">
          {CONTRAST_CHOICES.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={contrast === c}
              onClick={() => choose(theme, c)}
            >
              {CONTRAST_LABELS[c]}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
