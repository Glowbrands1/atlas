import { describe, it, expect } from "vitest";
import {
  ALL_PAGES,
  MAX_TOP_LEVEL,
  PRIMARY,
  SETTINGS_GROUP,
  TODAY_GROUP,
  WORK_GROUP,
  inSettingsGroup,
  inTodayGroup,
  inWorkGroup,
  matchPages,
  pageLabelFor,
  topLevelFor,
} from "../nav";
import { SECTIONS } from "@/app/(hub)/settings/sections";

/**
 * a.87 - the sidebar grouping, pinned. a.92 - the pin did its job: adding
 * Ledger took the top level to eight, this file failed, and the fold the Owner
 * chose (Calendar and Messages under Today) happened in the same release
 * instead of at 2 AM three items later. a.103 - it did its job AGAIN,
 * exactly as the a.99 comment predicted: Forge arrived, eight tripped the
 * pin, and the Owner ruled at the s59 kickoff - a Work group (Ledger, Watch,
 * Forge) whose parent navigates to the Ledger. Top level is six. Every
 * route that has ever existed must still be reachable, each exactly once.
 */

const ROUTES_AT_A86 = [
  "/", "/today", "/calendar", "/projects", "/messages", "/memory",
  "/learning", "/automations", "/system", "/status", "/settings",
];
// a.92 added /ledger (and the Today fold); a.99 added /watch; a.103 added
// /forge (and the Work fold); the rebuild added /finances, which takes the
// seventh and last top-level spot.
// a.123 added /voice: the Owner ruled to raise the limit to eight rather than
// fold Council, because Voice is a place they go (it replaced the corner orb).
const ALL_ROUTES = [...ROUTES_AT_A86, "/ledger", "/watch", "/forge", "/finances", "/voice"];

describe("sidebar grouping", () => {
  it("keeps the top level at or under the limit", () => {
    expect(PRIMARY.length).toBeLessThanOrEqual(MAX_TOP_LEVEL);
  });

  it("keeps every route that has ever existed, each exactly once", () => {
    const hrefs = ALL_PAGES.map((e) => e.href);
    for (const r of ALL_ROUTES) expect(hrefs.filter((h) => h === r)).toHaveLength(1);
    expect(hrefs).toHaveLength(ALL_ROUTES.length);
  });

  it("puts Memory and Status under Settings, as the Owner decided", () => {
    const under = SETTINGS_GROUP.map((e) => e.href);
    expect(under).toContain("/memory");
    expect(under).toContain("/status");
    expect(PRIMARY.map((e) => e.href)).not.toContain("/memory");
    expect(PRIMARY.map((e) => e.href)).not.toContain("/status");
  });

  it("puts Calendar and Messages under Today, as the Owner decided at 2B", () => {
    const under = TODAY_GROUP.map((e) => e.href);
    expect(under).toContain("/calendar");
    expect(under).toContain("/messages");
    expect(PRIMARY.map((e) => e.href)).not.toContain("/calendar");
    expect(PRIMARY.map((e) => e.href)).not.toContain("/messages");
  });

  it("puts Ledger, Watch and Forge under Work, as the Owner decided at item 4", () => {
    expect(WORK_GROUP.map((e) => e.href)).toEqual(["/ledger", "/watch", "/forge"]);
    // The Work parent navigates to the Ledger; Watch and Forge are not
    // top-level entries of their own any more.
    const work = PRIMARY.find((e) => e.label === "Work");
    expect(work?.href).toBe("/ledger");
    expect(PRIMARY.map((e) => e.href)).not.toContain("/watch");
    expect(PRIMARY.map((e) => e.href)).not.toContain("/forge");
  });

  it("is at the limit after Voice — the next entry must fold, not grow", () => {
    // Eight is MAX_TOP_LEVEL since a.123. The pin did its job again: Voice
    // tripped seven, and this time the Owner ruled to raise the limit and keep
    // Council where it is. The ninth entry fails this file, in the release
    // that adds it, which is the whole point of writing the rule down as a test.
    expect(PRIMARY.length).toBe(8);
    expect(PRIMARY.length).toBe(MAX_TOP_LEVEL);
  });

  it("gives Voice a top-level spot after the phone tabs, and it is the only voice entry", () => {
    expect(PRIMARY.map((e) => e.href)).toContain("/voice");
    expect(PRIMARY.findIndex((e) => e.href === "/voice")).toBeGreaterThanOrEqual(4);
    expect(topLevelFor("/voice")).toBe("/voice");
    expect(matchPages("voice")[0].href).toBe("/voice");
    expect(matchPages("hey atlas")[0].href).toBe("/voice");
  });

  it("gives Finances a top-level spot, and does not touch the phone tabs", () => {
    expect(PRIMARY.map((e) => e.href)).toContain("/finances");
    // Money is a place the Owner goes to do work, so it is top level rather than
    // filed under Settings — but it lands AFTER the four phone tabs, so
    // adding it does not silently reorder the thing their thumb has learned.
    expect(PRIMARY.findIndex((e) => e.href === "/finances")).toBeGreaterThanOrEqual(4);
    expect(topLevelFor("/finances")).toBe("/finances");
  });

  it("finds Finances by name and by what the Owner would actually type", () => {
    expect(matchPages("finances")[0].href).toBe("/finances");
    expect(matchPages("money")[0].href).toBe("/finances");
    expect(matchPages("net worth")[0].href).toBe("/finances");
    expect(matchPages("transactions")[0].href).toBe("/finances");
  });

  it("the first four top-level entries are the phone tabs", () => {
    expect(PRIMARY.slice(0, 4).map((e) => e.href)).toEqual(["/", "/today", "/projects", "/ledger"]);
  });

  it("lights the parent for any page in a group", () => {
    expect(topLevelFor("/memory")).toBe("/settings");
    expect(topLevelFor("/status")).toBe("/settings");
    expect(topLevelFor("/settings")).toBe("/settings");
    expect(topLevelFor("/calendar")).toBe("/today");
    expect(topLevelFor("/messages")).toBe("/today");
    expect(topLevelFor("/today")).toBe("/today");
    expect(topLevelFor("/ledger")).toBe("/ledger");
    expect(topLevelFor("/watch")).toBe("/ledger");
    expect(topLevelFor("/forge")).toBe("/ledger");
    expect(topLevelFor("/nowhere")).toBe("");
    // A room INSIDE a workspace lights its parent. /settings/voice is not a
    // nav entry — it is a room in the settings workspace — and before the
    // nested fallback existed the sidebar went dark the moment one opened.
    expect(topLevelFor("/settings/voice")).toBe("/settings");
    expect(topLevelFor("/settings/money")).toBe("/settings");
    expect(topLevelFor("/finances/2026-08")).toBe("/finances");
    // ...and a route that merely starts with the same letters is a different
    // route, so a bare startsWith would be wrong here.
    expect(topLevelFor("/settingsomething")).toBe("");
    // The nested fallback must not make "/" swallow every path in the app.
    expect(topLevelFor("/anything/at/all")).toBe("");
    expect(inSettingsGroup("/system")).toBe(true);
    expect(inSettingsGroup("/today")).toBe(false);
    expect(inTodayGroup("/messages")).toBe(true);
    expect(inTodayGroup("/system")).toBe(false);
    expect(inWorkGroup("/watch")).toBe(true);
    expect(inWorkGroup("/forge")).toBe(true);
    expect(inWorkGroup("/settings")).toBe(false);
  });
});

/**
 * The property voice.tsx's literal PAGE_LABELS map kept losing. It was
 * written once and drifted twice - first past /finances, /ledger, /watch,
 * /forge and /status, then past the nine settings rooms - and each miss was
 * silent: ATLAS simply read the URL path aloud to the model. Pinning the whole
 * route list here means the NEXT page fails this file on the day it is added,
 * rather than being described as "/whatever" until someone happens to hear it.
 */
describe("the page name ATLAS speaks", () => {
  const looksLikeAPath = (s: string) => s.startsWith("/");

  it("names every routed page, and never falls back to its path", () => {
    for (const page of ALL_PAGES) {
      const label = pageLabelFor(page.href);
      expect(label, page.href).not.toBe(page.href);
      expect(looksLikeAPath(label), page.href).toBe(false);
    }
  });

  it("names every settings room, and never falls back to its path", () => {
    for (const room of SECTIONS) {
      const label = pageLabelFor(room.href);
      expect(label, room.href).not.toBe(room.href);
      expect(looksLikeAPath(label), room.href).toBe(false);
      expect(label, room.href).toContain(room.id ? room.label : "Settings");
    }
  });

  it("uses the page's own name, not the name of the group it heads", () => {
    expect(pageLabelFor("/")).toBe("Chat");
    expect(pageLabelFor("/finances")).toBe("Finances");
    expect(pageLabelFor("/watch")).toBe("Watch");
    // /ledger is "Work" in PRIMARY because it heads the Work group; the page
    // the Owner is looking at is still the Ledger.
    expect(pageLabelFor("/ledger")).toBe("Ledger");
    expect(pageLabelFor("/settings")).toBe("Settings");
    expect(pageLabelFor("/settings/voice")).toBe("Voice (Settings)");
  });

  it("falls back to the parent page for a path nested under one", () => {
    expect(pageLabelFor("/finances/2026-08")).toBe("Finances");
    expect(pageLabelFor("/projects/acme")).toBe("Projects");
    expect(pageLabelFor("/settings/voice/lab")).toBe("Settings");
  });

  it("tolerates a trailing slash and an empty path", () => {
    expect(pageLabelFor("/settings/money/")).toBe("Money (Settings)");
    expect(pageLabelFor("/today/")).toBe("Today");
    expect(pageLabelFor("")).toBe("Chat");
  });

  it("keeps the raw path only for a route in no list at all", () => {
    expect(pageLabelFor("/nowhere")).toBe("/nowhere");
    expect(pageLabelFor("/settingsomething")).toBe("/settingsomething");
  });
});

describe("palette page matching", () => {
  it("finds a moved page by its old label", () => {
    expect(matchPages("learning")[0].href).toBe("/learning");
    expect(matchPages("memory")[0].href).toBe("/memory");
    expect(matchPages("status")[0].href).toBe("/status");
    expect(matchPages("calendar")[0].href).toBe("/calendar");
    expect(matchPages("messages")[0].href).toBe("/messages");
    expect(matchPages("watch")[0].href).toBe("/watch");
  });
  it("finds the Ledger by name and by what the Owner would type", () => {
    expect(matchPages("ledger")[0].href).toBe("/ledger");
    expect(matchPages("decisions")[0].href).toBe("/ledger");
  });
  it("finds the Forge by name and by what the Owner would type", () => {
    expect(matchPages("forge")[0].href).toBe("/forge");
    expect(matchPages("skills")[0].href).toBe("/forge");
  });
  it("prefix beats substring, in nav order", () => {
    expect(matchPages("s").map((e) => e.label).slice(0, 3)).toEqual(["Settings", "System", "Status"]);
    expect(matchPages("me").map((e) => e.label).slice(0, 2)).toEqual(["Messages", "Memory"]);
  });
  it("matches keywords and caps the list", () => {
    expect(matchPages("inbox")[0].href).toBe("/messages");
    expect(matchPages("uptime")[0].href).toBe("/status");
    expect(matchPages("e", 3)).toHaveLength(3);
    expect(matchPages("   ")).toEqual([]);
  });
});
