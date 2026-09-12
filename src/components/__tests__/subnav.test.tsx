// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

(process.env as { NODE_ENV?: string }).NODE_ENV = "test";

let path = "/memory";
vi.mock("next/navigation", () => ({ usePathname: () => path }));

const { cleanup, render, screen } = await import("@testing-library/react");
const { default: SubNav } = await import("../subnav");
const { SETTINGS_GROUP, TODAY_GROUP } = await import("@/lib/nav");

afterEach(cleanup);

/**
 * a.87 - the tabs between the pages that moved under Settings. One link per
 * page in the group, the current page marked aria-current, every link an
 * unchanged route. a.92 - the same component serves the Today group
 * (Today · Calendar · Messages), chosen by prop.
 */
describe("SubNav", () => {
  it("renders one link per page in the Settings group", () => {
    render(<SubNav />);
    const links = screen.getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(SETTINGS_GROUP.map((e) => e.href));
  });

  it("renders the Today group when asked (a.92)", () => {
    path = "/calendar";
    render(<SubNav group="today" />);
    const links = screen.getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(TODAY_GROUP.map((e) => e.href));
    const current = links.filter((l) => l.getAttribute("aria-current") === "page");
    expect(current).toHaveLength(1);
    expect(current[0].textContent).toBe("Calendar");
    expect(screen.getByRole("navigation", { name: "Today sections" })).toBeTruthy();
  });

  it("marks the current page and nothing else", () => {
    path = "/status";
    render(<SubNav />);
    const current = screen.getAllByRole("link").filter((l) => l.getAttribute("aria-current") === "page");
    expect(current).toHaveLength(1);
    expect(current[0].textContent).toBe("Status");
  });

  it("is a labelled navigation landmark", () => {
    render(<SubNav />);
    expect(screen.getByRole("navigation", { name: "Settings sections" })).toBeTruthy();
  });
});
