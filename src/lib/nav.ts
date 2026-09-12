/**
 * a.87 - the sidebar, as data (build-queue item 1: sidebar declutter).
 * a.99 - Watch arrives (item 3B) and takes the seventh - and last - free
 * top-level spot; it is a place the Owner goes to do work (read the digest, save
 * to the swipe file). Forge (item 4) will trip nav.test.ts at eight, on
 * purpose, and that is when the next fold gets decided.
 * rebuild - Finances arrives and takes the SEVENTH and last free spot, on
 * the same rule: money is a place the Owner goes to do work, not a thing that
 * describes ATLAS. The top level is now AT the limit by design - the next
 * entry after this one trips the pin in nav.test.ts and forces the fold to
 * be decided in that release rather than three items later.
 * a.103 - Forge arrives (item 4) and the fold happens exactly there, by
 * the Owner's ruling at the s59 kickoff: a WORK group - Ledger, Watch, Forge -
 * whose parent entry navigates to the Ledger. Top level is now SIX; every
 * route still answers; the tab row and the palette reach everything.
 * a.92 - the Ledger arrives (item 2B) and the sidebar folds again, exactly
 * the way the a.87 test said it would: adding an eighth top-level entry
 * fails nav.test.ts on purpose, and that failure is the moment to group,
 * not to grow. The Owner's ruling for this round: Calendar and Messages move
 * under Today - the day's page owns the day's schedule and the day's mail -
 * and Ledger takes a top-level spot, because "what did I decide about X"
 * is a place they go to do work. Top level is now SIX. Nothing is deleted;
 * every old route still answers, grouped pages carry a sub-nav, and the ⌘K
 * palette finds any page by name.
 *
 * The rule the Owner set stands: a top-level entry is a PLACE THEY GOES TO DO WORK.
 * Things that DESCRIBE ATLAS live under Settings; the day's satellites live
 * under Today.
 *
 * Pure data and pure functions, so the grouping is testable without React:
 * the test pins the count (≤ MAX_TOP_LEVEL), the fact that every route
 * appears exactly once, and the palette matching.
 */

import { SECTIONS } from "@/app/(hub)/settings/sections";

export interface NavEntry {
  href: string;
  label: string;
  /** one line for the palette and for tooltips */
  hint: string;
  /** extra words the palette matches on (old label, synonyms) */
  keywords?: string[];
}

/**
 * The rule of thumb, written down so a future entry can be judged by it.
 * a.123 - raised from seven to eight by the Owner's ruling: Voice arrives as a
 * PLACE (a full page with a face, replacing the corner orb) and they chose to
 * grow the top level rather than fold Council. Eight is the new pin.
 */
export const MAX_TOP_LEVEL = 8;

/** Top-level: places the Owner goes to do work. Order = phone tab order for the first four. */
export const PRIMARY: NavEntry[] = [
  { href: "/", label: "Chat", hint: "Talk to ATLAS in text", keywords: ["home", "talk", "text"] },
  { href: "/today", label: "Today", hint: "The morning brief, the day ahead, calendar and messages", keywords: ["brief", "day"] },
  { href: "/projects", label: "Projects", hint: "Your projects - entries and decisions", keywords: ["project"] },
  { href: "/ledger", label: "Work", hint: "The Ledger, the Watch digest and the Skill Forge", keywords: ["ledger", "watch", "forge", "decisions", "digest"] },
  { href: "/voice", label: "Voice", hint: "Talk to ATLAS face to face - say Hey ATLAS or press start", keywords: ["speak", "talk", "call", "microphone", "listen", "presence", "hey atlas"] },
  { href: "/finances", label: "Finances", hint: "Accounts, balances, holdings and where it went", keywords: ["money", "accounts", "balance", "spend", "spending", "transactions", "net worth", "budget", "cash"] },
  { href: "/learning", label: "Council", hint: "Council sessions and what ATLAS has learned", keywords: ["learning", "deliberation", "seats", "session"] },
  { href: "/settings", label: "Settings", hint: "Every dial, plus System, Status, Memory and Automations", keywords: ["preferences", "config"] },
];

/**
 * Under Work: the standing work products (a.103 - the Owner's fold when Forge
 * arrived, decided at the s59 kickoff exactly as the a.99 comment said it
 * would be). The parent navigates to the Ledger - the most-asked of the
 * three - and the tab row moves between them.
 */
export const WORK_GROUP: NavEntry[] = [
  { href: "/ledger", label: "Ledger", hint: "What you decided, and when - with the source", keywords: ["decisions", "decided", "record", "history"] },
  { href: "/watch", label: "Watch", hint: "The weekly design digest - five things worth stealing", keywords: ["digest", "design", "aesthetics", "swipe", "inspiration"] },
  { href: "/forge", label: "Forge", hint: "Skills ATLAS proposes from what you keep asking for", keywords: ["skills", "skill", "proposals", "forge"] },
];

/** Under Today: the day's satellites (a.92 - the Owner's fold when Ledger landed). */
export const TODAY_GROUP: NavEntry[] = [
  { href: "/today", label: "Today", hint: "The morning brief and the day ahead" },
  { href: "/calendar", label: "Calendar", hint: "Google and ICS calendars, synced", keywords: ["events", "schedule"] },
  { href: "/messages", label: "Messages", hint: "Inbox and the approve-and-send outbox", keywords: ["inbox", "outbox", "email", "sms"] },
];

/** Under Settings: the pages that describe ATLAS rather than do work. */
export const SETTINGS_GROUP: NavEntry[] = [
  { href: "/settings", label: "Settings", hint: "Voice, money, site health, Google, device, keys" },
  { href: "/system", label: "System", hint: "The system map and the deep check", keywords: ["map", "check", "deepcheck", "architecture"] },
  { href: "/status", label: "Status", hint: "Uptime history and incidents for the three sites", keywords: ["uptime", "incidents", "sites", "health"] },
  { href: "/memory", label: "Memory", hint: "Everything ATLAS knows, searchable", keywords: ["memories", "facts", "brain"] },
  { href: "/automations", label: "Automations", hint: "Standing prompts the pulse runs on its own", keywords: ["scheduled", "prompts", "cron", "pulse"] },
];

/** The groups, keyed by the top-level entry that owns them. */
export const GROUPS: Record<string, NavEntry[]> = {
  "/today": TODAY_GROUP,
  "/settings": SETTINGS_GROUP,
  "/ledger": WORK_GROUP,
};

/** Every routed page ATLAS has, each once. */
export const ALL_PAGES: NavEntry[] = [
  ...PRIMARY.filter((e) => e.href !== "/settings" && e.href !== "/today" && e.href !== "/ledger"),
  ...TODAY_GROUP,
  ...SETTINGS_GROUP,
  ...WORK_GROUP,
];

/**
 * Which top-level entry is lit for a pathname. A group's children light its
 * parent.
 *
 * Exact matches first, then a NESTED-PATH fallback, and the order matters:
 * /settings/voice is a room inside the Settings workspace, not a page in
 * nav.ts, so an exact-only lookup returned "" and the sidebar went dark the
 * moment the Owner opened a settings room. The fallback is prefixed with a slash
 * ("/settings/") rather than a bare startsWith, so a future /settingsomething
 * is a different route and lights nothing — the same guard isRebuilt() uses.
 *
 * Deliberately NOT a way to add pages: a nested path lights its parent, it
 * does not become an entry. ALL_PAGES and the ⌘K palette are unchanged.
 */
export function topLevelFor(pathname: string): string {
  for (const [parent, entries] of Object.entries(GROUPS)) {
    if (entries.some((e) => e.href === pathname)) return parent;
  }
  const hit = PRIMARY.find((e) => e.href === pathname);
  if (hit) return hit.href;

  for (const [parent, entries] of Object.entries(GROUPS)) {
    if (entries.some((e) => pathname.startsWith(e.href + "/"))) return parent;
  }
  const nested = PRIMARY.find((e) => e.href !== "/" && pathname.startsWith(e.href + "/"));
  return nested ? nested.href : "";
}

/** The label a routed page carries, wherever it is filed. */
function labelForHref(href: string): string | null {
  return (
    ALL_PAGES.find((e) => e.href === href)?.label ??
    PRIMARY.find((e) => e.href === href)?.label ??
    null
  );
}

/**
 * The human name for a pathname - what ATLAS calls the page when she tells the
 * model which one the Owner is looking at.
 *
 * DERIVED, not listed. voice.tsx carried a literal pathname->name map and it
 * drifted twice while nobody noticed: a route missing from the map was spoken
 * as its raw URL ("the Owner is currently looking at the /finances page"), which is
 * the failure mode a literal map always has - it is only correct on the day
 * it is written, and nothing fails when it stops being. Reading nav.ts and
 * sections.ts instead means a new page is named the moment it is routed.
 *
 * Resolution order, most specific first: a settings ROOM, then an exact
 * routed page, then the parent of a nested path (via topLevelFor, so
 * /finances/2026-08 is "Finances" rather than a URL). The raw path survives
 * only for a route that is in no list at all - genuinely unknown, and better
 * spoken oddly than not at all.
 *
 * Note the ledger: ALL_PAGES is consulted before PRIMARY, so /ledger is
 * "Ledger" - its page name - and not "Work", the name of the group it heads.
 */
export function pageLabelFor(pathname: string): string {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname || "/";

  const room = SECTIONS.find((s) => s.href === clean);
  if (room) return room.id ? `${room.label} (Settings)` : "Settings";

  const exact = labelForHref(clean);
  if (exact) return exact;

  const parent = topLevelFor(clean);
  return (parent && labelForHref(parent)) || clean;
}

export function inSettingsGroup(pathname: string): boolean {
  return SETTINGS_GROUP.some((e) => e.href === pathname);
}

export function inTodayGroup(pathname: string): boolean {
  return TODAY_GROUP.some((e) => e.href === pathname);
}

export function inWorkGroup(pathname: string): boolean {
  return WORK_GROUP.some((e) => e.href === pathname);
}

/**
 * Palette matching, three tiers in nav order: label starts with the query,
 * then a keyword starts with it, then anything contains it. Case-insensitive,
 * at most `limit` pages - so "s" gives Settings, System, Status first and
 * "me" gives Messages then Memory.
 */
export function matchPages(query: string, limit = 5): NavEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const starts = (s: string) => s.toLowerCase().startsWith(q);
  const has = (s: string) => s.toLowerCase().includes(q);
  const out: NavEntry[] = [];
  for (const e of ALL_PAGES) if (starts(e.label)) out.push(e);
  for (const e of ALL_PAGES) {
    if (!out.includes(e) && (e.keywords ?? []).some(starts)) out.push(e);
  }
  for (const e of ALL_PAGES) {
    if (!out.includes(e) && (has(e.label) || (e.keywords ?? []).some(has) || has(e.hint))) out.push(e);
  }
  return out.slice(0, limit);
}
