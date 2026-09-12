/**
 * The settings workspace, as data.
 *
 * WHY THIS FILE EXISTS AT ALL. Settings was one 1,644-line client component
 * with a seven-way `useState` tab switch inside it. Every room's markup,
 * every room's fetches and every room's local state lived in the same
 * module, so opening Settings to change the theme downloaded the ElevenLabs
 * voice lab, the subscription editor and the security boundary tester. The
 * tab id was also state, not a URL, so a room could not be linked to, could
 * not be reloaded into, and the back button walked out of Settings entirely
 * rather than back one room.
 *
 * Each room is a ROUTE now. That fixes all three at once — Next code-splits
 * per route, the URL names the room, and back means back — and it is the
 * shape the Owner's standing rule asks for: split a crowded workflow into separate
 * workspaces rather than stacking it into one column.
 *
 * The rooms are grouped by WHAT THE READER CAME TO DO, not by which API
 * serves them:
 *
 *   ATLAS        what she is       — how she sounds, thinks and remembers
 *   Account    what it costs     — money, connections, devices
 *   This app   how it behaves    — appearance and the security boundary
 *
 * Pure data and pure functions, no React, no DOM: the grouping and the
 * active-room resolution are testable without mounting anything, which is
 * the same bargain src/lib/nav.ts made for the sidebar.
 *
 * NOT ADDED TO src/lib/nav.ts ON PURPOSE. nav.ts holds routes that appear in
 * the sidebar or the ⌘K palette, and nav.test.ts pins that list exactly.
 * These are rooms INSIDE one workspace, reached from the workspace's own
 * rail — the same relationship /finances has with its filters. Putting them
 * in the sidebar would put nine more entries in a palette that already
 * decided seven top-level items is the ceiling.
 */

export type SectionGroup = "atlas" | "account" | "app";

export interface Section {
  /** Last URL segment. The empty string is the index room, /settings itself. */
  id: string;
  href: string;
  label: string;
  /** One line, shown under the label on the index and as the rail tooltip. */
  blurb: string;
  group: SectionGroup;
}

export const GROUP_LABELS: Record<SectionGroup, string> = {
  atlas: "ATLAS",
  account: "Account",
  app: "This app",
};

/** Rail order. Overview first because it is the one that answers "is it working". */
export const SECTIONS: readonly Section[] = [
  {
    id: "",
    href: "/settings",
    label: "Overview",
    blurb: "Version, engine, deploy and the deep check",
    group: "atlas",
  },
  {
    id: "voice",
    href: "/settings/voice",
    label: "Voice",
    blurb: "Which engine speaks, what her voice is made of, and the lab",
    group: "atlas",
  },
  {
    id: "brains",
    href: "/settings/brains",
    label: "Brains",
    blurb: "Every model that can answer, and whether it actually does",
    group: "atlas",
  },
  {
    id: "knowledge",
    href: "/settings/knowledge",
    label: "Knowledge",
    blurb: "What she remembers, and how it is kept clean",
    group: "atlas",
  },
  {
    id: "money",
    href: "/settings/money",
    label: "Money",
    blurb: "Subscriptions, metered rates and what ATLAS costs a month",
    group: "account",
  },
  {
    id: "integrations",
    href: "/settings/integrations",
    label: "Integrations",
    blurb: "Google accounts — calendars, mail and texts",
    group: "account",
  },
  {
    id: "devices",
    href: "/settings/devices",
    label: "Devices",
    blurb: "Notifications, the iPhone app and the PC helper",
    group: "account",
  },
  {
    id: "appearance",
    href: "/settings/appearance",
    label: "Appearance",
    blurb: "Theme and contrast for this browser",
    group: "app",
  },
  {
    id: "security",
    href: "/settings/security",
    label: "Security",
    blurb: "The fence, the boundary test and which secrets are set",
    group: "app",
  },
];

/** The rail, already grouped, in declaration order. Empty groups never appear. */
export function sectionGroups(): { group: SectionGroup; label: string; sections: Section[] }[] {
  const order: SectionGroup[] = ["atlas", "account", "app"];
  return order
    .map((group) => ({
      group,
      label: GROUP_LABELS[group],
      sections: SECTIONS.filter((s) => s.group === group),
    }))
    .filter((g) => g.sections.length > 0);
}

/**
 * Which room a pathname is in.
 *
 * Exact match only, and that is deliberate: a prefix match would light
 * Overview for every room, because every room's href starts with "/settings".
 * A trailing slash is tolerated because Next will serve one and a rail that
 * silently unlights on "/settings/voice/" is a bug nobody would think to
 * look for.
 */
export function sectionFor(pathname: string): Section | null {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return SECTIONS.find((s) => s.href === clean) ?? null;
}

/** True for any path inside the settings workspace, including the index. */
export function inSettingsWorkspace(pathname: string): boolean {
  return pathname === "/settings" || pathname.startsWith("/settings/");
}
