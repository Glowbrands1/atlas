// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

// Vercel's prebuild runs this suite with NODE_ENV=production, and React's
// production build has no act() - testing-library dies with "React.act is
// not a function" while the same file passes locally, where vitest defaults
// NODE_ENV to "test". Pin the env BEFORE anything loads react, and import
// react-dom's world dynamically so the pin actually wins the race.
(process.env as { NODE_ENV?: string }).NODE_ENV = "test"; // the type is read-only; the runtime is not
const { cleanup, render, screen } = await import("@testing-library/react");

/**
 * a.81 - the first test that RENDERS anything. 499 tests and not one of
 * them mounted a component: every classList decision, every conditional
 * slot and every formatting branch in the UI failed silently. This suite
 * starts at the bottom - ui.tsx, the primitives every page composes - and
 * asserts the decisions, not the styling: which tone class a pill picks,
 * whether an optional slot renders at all, what a bar does when max is 0.
 *
 * jsdom is per-file (the pragma above), so the other 32 suites keep the
 * node environment they were written for.
 */

import {
  BarRow,
  Card,
  EmptyState,
  ImportanceDots,
  PageHeader,
  StatusPill,
  cn,
  timeAgo,
} from "../ui";

afterEach(cleanup);

describe("cn", () => {
  it("keeps strings and drops every falsy shape a caller passes", () => {
    expect(cn("a", false, null, undefined, "b")).toBe("a b");
    expect(cn()).toBe("");
  });
});

describe("StatusPill - tone is a decision, not a style", () => {
  const toneClass: Record<string, string> = {
    green: "text-emerald-300",
    amber: "text-amber-300",
    zinc: "text-zinc-400",
    sky: "text-sky-300",
  };
  for (const [tone, cls] of Object.entries(toneClass)) {
    it(`${tone} renders ${cls} and none of the other tones`, () => {
      const { container } = render(
        <StatusPill tone={tone as "green" | "amber" | "zinc" | "sky"}>x</StatusPill>
      );
      const pill = container.firstElementChild as HTMLElement;
      expect(pill.className).toContain(cls);
      for (const other of Object.values(toneClass))
        if (other !== cls) expect(pill.className).not.toContain(other);
    });
  }
  it("renders its children", () => {
    render(<StatusPill tone="green">All systems operational</StatusPill>);
    expect(screen.getByText("All systems operational")).toBeTruthy();
  });
});

describe("Card", () => {
  it("is glass, and glass-hover only when asked", () => {
    const { container: plain } = render(<Card>a</Card>);
    const { container: hov } = render(<Card hover>b</Card>);
    expect((plain.firstElementChild as HTMLElement).className).toContain("glass");
    expect((plain.firstElementChild as HTMLElement).className).not.toContain("glass-hover");
    expect((hov.firstElementChild as HTMLElement).className).toContain("glass-hover");
  });
  it("passes the caller's className through", () => {
    const { container } = render(<Card className="p-5">c</Card>);
    expect((container.firstElementChild as HTMLElement).className).toContain("p-5");
  });
});

describe("PageHeader - optional slots stay optional", () => {
  it("renders the title as the page's h1", () => {
    render(<PageHeader title="Status" />);
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("Status");
  });
  it("no sub, no sub paragraph; a sub renders verbatim", () => {
    const { container } = render(<PageHeader title="t" />);
    expect(container.querySelectorAll("p").length).toBe(0);
    render(<PageHeader title="t" sub="Sites every five minutes." />);
    expect(screen.getByText("Sites every five minutes.")).toBeTruthy();
  });
  it("actions land in the header when given", () => {
    render(<PageHeader title="t" actions={<button>Check now</button>} />);
    expect(screen.getByRole("button", { name: "Check now" })).toBeTruthy();
  });
});

describe("EmptyState", () => {
  it("title always, sub and icon only when given", () => {
    const { container } = render(<EmptyState title="No sites configured" />);
    expect(screen.getByText("No sites configured")).toBeTruthy();
    expect(container.querySelectorAll("p").length).toBe(1);
    render(<EmptyState title="t" sub="The probe table is empty." icon={<svg data-testid="i" />} />);
    expect(screen.getByText("The probe table is empty.")).toBeTruthy();
    expect(screen.getByTestId("i")).toBeTruthy();
  });
});

describe("ImportanceDots - exactly n of five are lit", () => {
  it("3/5 lights three and leaves two dark", () => {
    const { container } = render(<ImportanceDots n={3} />);
    const dots = [...container.querySelectorAll("span span")] as HTMLElement[];
    expect(dots.length).toBe(5);
    expect(dots.filter((d) => d.className.includes("bg-emerald-400/80")).length).toBe(3);
    expect(dots.filter((d) => d.className.includes("bg-zinc-700")).length).toBe(2);
    expect((container.firstElementChild as HTMLElement).title).toBe("importance 3/5");
  });
  it("0 lights none; 5 lights all", () => {
    const zero = render(<ImportanceDots n={0} />).container;
    expect([...zero.querySelectorAll("span span")].every((d) => (d as HTMLElement).className.includes("bg-zinc-700"))).toBe(true);
    const five = render(<ImportanceDots n={5} />).container;
    expect([...five.querySelectorAll("span span")].every((d) => (d as HTMLElement).className.includes("bg-emerald-400/80"))).toBe(true);
  });
});

describe("BarRow - the width math", () => {
  function widthOf(container: HTMLElement): string {
    return (container.querySelector(".bar-grow") as HTMLElement).style.width;
  }
  it("value/max becomes the bar's width", () => {
    const { container } = render(<BarRow label="anthropic" value={50} max={100} pct={50} />);
    expect(widthOf(container)).toBe("50%");
  });
  it("a tiny value still shows a 4% sliver, and max=0 divides nothing", () => {
    const tiny = render(<BarRow label="x" value={1} max={1000} pct={0} />).container;
    expect(widthOf(tiny)).toBe("4%");
    const zero = render(<BarRow label="x" value={0} max={0} pct={0} />).container;
    expect(widthOf(zero)).toBe("0%");
  });
  it("prints the count and the percentage next to the bar", () => {
    render(<BarRow label="gemini" value={7} max={10} pct={70} />);
    expect(screen.getByText("7 · 70%")).toBeTruthy();
  });
});

describe("timeAgo - the thresholds", () => {
  it("walks every band from seconds to the date fallback", () => {
    vi.useFakeTimers();
    try {
      const now = new Date("2026-08-22T12:00:00Z");
      vi.setSystemTime(now);
      const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
      expect(timeAgo(null)).toBe("never");
      expect(timeAgo(undefined)).toBe("never");
      expect(timeAgo(ago(30 * 1000))).toBe("just now");
      expect(timeAgo(ago(2 * 60 * 1000))).toBe("2m ago");
      expect(timeAgo(ago(90 * 60 * 1000))).toBe("1h ago"); // 5400 s: the band edge a wrong threshold moves first
      expect(timeAgo(ago(3 * 3600 * 1000))).toBe("3h ago");
      expect(timeAgo(ago(2 * 86400 * 1000))).toBe("2d ago");
      expect(timeAgo(ago(10 * 86400 * 1000))).toMatch(/^Aug \d+$/);
    } finally {
      vi.useRealTimers();
    }
  });
});
