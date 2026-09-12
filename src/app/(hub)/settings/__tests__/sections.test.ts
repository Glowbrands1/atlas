import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  GROUP_LABELS,
  SECTIONS,
  inSettingsWorkspace,
  sectionFor,
  sectionGroups,
} from "../sections";

const settingsDir = fileURLToPath(new URL("../", import.meta.url));
const libDir = fileURLToPath(new URL("../../../../lib/", import.meta.url));

/**
 * The rail is a promise: every name on it is a page you can open.
 *
 * The failure this file exists to catch is silent and structural, not
 * visual. A room can be renamed, a directory can be moved, an href can be
 * mistyped, and nothing in the type system notices — Next simply serves a
 * 404 for a link the rail is still drawing. So the list is checked against
 * the FILE SYSTEM: for every section there must be a page.tsx at the path
 * its href implies, and every page.tsx under settings/ must have a section
 * pointing at it. Both directions, because either one alone passes while the
 * other rots.
 */
describe("the settings rooms", () => {
  it("has a unique id, href and label for every room", () => {
    expect(new Set(SECTIONS.map((s) => s.id)).size).toBe(SECTIONS.length);
    expect(new Set(SECTIONS.map((s) => s.href)).size).toBe(SECTIONS.length);
    expect(new Set(SECTIONS.map((s) => s.label)).size).toBe(SECTIONS.length);
  });

  it("has exactly one index room, and it is /settings", () => {
    const index = SECTIONS.filter((s) => s.id === "");
    expect(index).toHaveLength(1);
    expect(index[0].href).toBe("/settings");
    // First in the rail. The room that answers "is this working" is the one
    // you land on.
    expect(SECTIONS[0]).toBe(index[0]);
  });

  it("derives every href from its id, so the two cannot disagree", () => {
    for (const s of SECTIONS) {
      expect(s.href).toBe(s.id === "" ? "/settings" : "/settings/" + s.id);
    }
  });

  it("gives every room a blurb — the rail tooltip and the index card use it", () => {
    for (const s of SECTIONS) {
      expect(s.blurb.length).toBeGreaterThan(15);
      expect(s.label.length).toBeGreaterThan(0);
    }
  });

  it("has a real page.tsx behind every room", () => {
    for (const s of SECTIONS) {
      const file = settingsDir + (s.id === "" ? "" : s.id + "/") + "page.tsx";
      expect(existsSync(file), `${s.href} has no page at ${file}`).toBe(true);
    }
  });

  it("has a room for every page.tsx — no orphan route", () => {
    // The other direction, read off the disk rather than off a second list.
    // A page added without a rail entry is a page nobody can reach except by
    // typing the URL, and a list maintained by hand would be the same class
    // of bug one level up.
    const onDisk = readdirSync(settingsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(settingsDir + d.name + "/page.tsx"))
      .map((d) => d.name);
    const declared = SECTIONS.filter((s) => s.id !== "").map((s) => s.id);
    expect(onDisk.sort()).toEqual(declared.sort());
  });
});

describe("grouping", () => {
  it("puts every room in exactly one group, and every group has a label", () => {
    const grouped = sectionGroups().flatMap((g) => g.sections);
    expect(grouped).toHaveLength(SECTIONS.length);
    expect(new Set(grouped)).toEqual(new Set(SECTIONS));
    for (const g of sectionGroups()) expect(g.label).toBe(GROUP_LABELS[g.group]);
  });

  it("keeps declaration order inside a group", () => {
    for (const g of sectionGroups()) {
      const declared = SECTIONS.filter((s) => s.group === g.group);
      expect(g.sections).toEqual(declared);
    }
  });
});

describe("resolving the active room", () => {
  it("matches a room exactly, never by prefix", () => {
    // The bug a bare startsWith would cause: every room's href begins with
    // "/settings", so Overview would light on all nine.
    expect(sectionFor("/settings")?.label).toBe("Overview");
    expect(sectionFor("/settings/voice")?.label).toBe("Voice");
    expect(sectionFor("/settings/security")?.label).toBe("Security");
  });

  it("tolerates a trailing slash", () => {
    expect(sectionFor("/settings/voice/")?.href).toBe("/settings/voice");
    expect(sectionFor("/settings/")?.href).toBe("/settings");
  });

  it("returns null rather than guessing", () => {
    expect(sectionFor("/settings/nowhere")).toBeNull();
    expect(sectionFor("/finances")).toBeNull();
    // A route that merely starts with the same letters is a different route.
    expect(sectionFor("/settingsomething")).toBeNull();
  });

  it("knows what is inside the workspace", () => {
    expect(inSettingsWorkspace("/settings")).toBe(true);
    expect(inSettingsWorkspace("/settings/money")).toBe(true);
    expect(inSettingsWorkspace("/settingsomething")).toBe(false);
    expect(inSettingsWorkspace("/system")).toBe(false);
  });
});

const css = readFileSync(
  fileURLToPath(new URL("../../../../styles/settings.css", import.meta.url)),
  "utf8"
);

/**
 * The stylesheet half of "status is never colour alone", and of the rules
 * the figure/meter primitives depend on.
 *
 * It lives HERE rather than beside parts.test.tsx for a mechanical reason:
 * that file runs under jsdom, where import.meta.url is an http URL and
 * node:fs cannot open it. Same reason stylesheet.rules.test.ts keeps the
 * finances figure rules out of the component test.
 */
describe("the rooms and the styles agree", () => {
  it("draws the workspace from settings.css, not from the legacy sheet", () => {
    expect(css).toMatch(/\.set\s*\{/);
    expect(css).toMatch(/var\(--surface-1\)/);
  });

  for (const tone of ["ok", "warn", "danger"]) {
    it(`prints a mark for the ${tone} tone, not just a colour`, () => {
      const value = new RegExp(
        `\\.set-value\\[data-tone="${tone}"\\]::before\\s*\\{[^}]*content:`
      );
      const line = new RegExp(
        `\\.set-status-line\\[data-tone="${tone}"\\]::before\\s*\\{[^}]*content:`
      );
      expect(css, `.set-value ${tone} has no mark`).toMatch(value);
      expect(css, `.set-status-line ${tone} has no mark`).toMatch(line);
    });
  }

  it("gives every pill a hairline, in every theme", () => {
    // The shape half for pills. A tint-only pill vanishes under
    // forced-colours and reads as nothing on a monochrome print.
    expect(/\.set-pill\s*\{[^}]*box-shadow:\s*inset/.test(css)).toBe(true);
  });

  it("never sizes the meter fill from an inherited custom property", () => {
    // A custom property on an ancestor inherits to every descendant, so one
    // change restyles the subtree. The width is inline, on the fill itself.
    const fill = /\.set-meter-fill\s*\{([^}]*)\}/.exec(css);
    expect(fill).not.toBeNull();
    expect(fill?.[1]).not.toMatch(/width:\s*var\(/);
    expect(fill?.[1]).not.toMatch(/animation|transition/);
  });

  it("keeps every numeric column tabular", () => {
    for (const sel of [".set-value", ".set-tile dd", ".set-count dd", ".set-item-amount"]) {
      const m = new RegExp(
        sel.replace(/[.\s]/g, (c) => (c === "." ? "\\." : "\\s+")) + "\\s*\\{([^}]*)\\}"
      ).exec(css);
      expect(m, `${sel} missing`).not.toBeNull();
      expect(m?.[1], `${sel} is not tabular`).toMatch(/font-variant-numeric:\s*tabular-nums/);
    }
  });

  it("is on the rebuilt list, so the shell does not pin it to the old palette", () => {
    const theme = readFileSync(libDir + "theme.ts", "utf8");
    expect(theme).toMatch(/REBUILT_ROUTES[^\n]*"\/settings"/);
  });
});
