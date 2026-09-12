// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

// Same preamble as the other component tests: pin NODE_ENV before react
// loads, or the production build's missing act() kills the suite on Vercel's
// prebuild.
(process.env as { NODE_ENV?: string }).NODE_ENV = "test";

let path = "/settings";
vi.mock("next/navigation", () => ({ usePathname: () => path }));

const { cleanup, render, screen, within } = await import("@testing-library/react");
const { default: SettingsChrome } = await import("../settings-chrome");
const { SECTIONS } = await import("../sections");
const { SETTINGS_GROUP } = await import("@/lib/nav");

afterEach(cleanup);

const rail = () => screen.getByRole("navigation", { name: "Settings rooms" });
const groupNav = () => screen.getByRole("navigation", { name: "Settings sections" });

function mount(at: string) {
  path = at;
  return render(
    <SettingsChrome>
      <p>room content</p>
    </SettingsChrome>
  );
}

/**
 * The workspace chrome.
 *
 * Three things only a mounted component can be wrong about, and all three
 * were live bugs in the tab version this replaces:
 *
 *   1. Every room is reachable from every other room. The tab bar was
 *      rendered by the page, so it existed only while that page was mounted;
 *      the rail is in the layout, so it survives the navigation.
 *   2. Exactly ONE thing is marked current. A prefix match would light
 *      Overview in all nine rooms, because every href starts with /settings.
 *   3. The Settings entry in the group row stays current inside a room. The
 *      old `pathname === href` check unlit it the moment you opened
 *      /settings/voice, so the page you were on claimed you were not on it.
 */
describe("SettingsChrome", () => {
  it("draws one rail link per room, in declaration order", () => {
    mount("/settings");
    const links = within(rail()).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(SECTIONS.map((s) => s.href));
    expect(links.map((l) => l.textContent)).toEqual(SECTIONS.map((s) => s.label));
  });

  it("reaches every room from every room", () => {
    // The property the tab bar could not have: the rail is in the layout, so
    // it is identical no matter which room is open.
    for (const s of SECTIONS) {
      cleanup();
      mount(s.href);
      const hrefs = within(rail())
        .getAllByRole("link")
        .map((l) => l.getAttribute("href"));
      expect(hrefs).toEqual(SECTIONS.map((x) => x.href));
    }
  });

  it("marks exactly one room current, and it is the one you are in", () => {
    for (const s of SECTIONS) {
      cleanup();
      mount(s.href);
      const current = within(rail())
        .getAllByRole("link")
        .filter((l) => l.getAttribute("aria-current") === "page");
      expect(current, `${s.href} lit ${current.length} rail links`).toHaveLength(1);
      expect(current[0].getAttribute("href")).toBe(s.href);
    }
  });

  it("lights nothing rather than guessing, for a room the rail does not know", () => {
    // Falling back to the index would light Overview for a page that is not
    // Overview — a nav lying about where you are.
    mount("/settings/nowhere");
    const current = within(rail())
      .getAllByRole("link")
      .filter((l) => l.getAttribute("aria-current") === "page");
    expect(current).toHaveLength(0);
  });

  it("keeps Settings current in the group row inside every room", () => {
    for (const s of SECTIONS) {
      cleanup();
      mount(s.href);
      const current = within(groupNav())
        .getAllByRole("link")
        .filter((l) => l.getAttribute("aria-current") === "page");
      expect(current, `${s.href} lit ${current.length} group links`).toHaveLength(1);
      expect(current[0].getAttribute("href")).toBe("/settings");
    }
  });

  it("lists the same sibling pages as src/lib/nav.ts, in the same order", () => {
    // It is a redrawn SubNav, not a second list. If the two ever disagree,
    // one of them is hiding a page.
    mount("/settings");
    const links = within(groupNav()).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(SETTINGS_GROUP.map((e) => e.href));
  });

  it("does not claim Settings when a sibling page is open", () => {
    mount("/memory");
    const current = within(groupNav())
      .getAllByRole("link")
      .filter((l) => l.getAttribute("aria-current") === "page");
    expect(current).toHaveLength(1);
    expect(current[0].getAttribute("href")).toBe("/memory");
  });

  it("renders the room it is given", () => {
    mount("/settings/voice");
    expect(screen.getByText("room content")).toBeTruthy();
  });

  it("names both navigation landmarks", () => {
    mount("/settings");
    expect(rail()).toBeTruthy();
    expect(groupNav()).toBeTruthy();
  });

  it("groups the rail, and every group heading is in the document", () => {
    // The headings are visually hidden on the phone and shown on the desktop
    // — but they are in the DOM in both, so a screen reader gets the
    // structure either way.
    mount("/settings");
    for (const label of ["ATLAS", "Account", "This app"]) {
      expect(within(rail()).getByText(label)).toBeTruthy();
    }
  });
});
