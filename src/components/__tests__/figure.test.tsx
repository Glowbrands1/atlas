// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

// Same preamble as ui.test.tsx: Vercel's prebuild runs with NODE_ENV=production,
// where React has no act() and testing-library dies. Pin it before react loads.
(process.env as { NODE_ENV?: string }).NODE_ENV = "test";
const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");

import { formatMoney } from "@/lib/finances";
const { Figure } = await import("../figure");

/**
 * Rule 7, proved rather than asserted in a comment.
 *
 * A count-up from $0 to $4,182 shows roughly fifty numbers and every one of
 * them is false. The test that matters is therefore not "does it animate" —
 * it is "how many DISTINCT STRINGS does this component ever put on screen
 * for one change", and the answer has to be two: the old true value and the
 * new true value.
 *
 * That is checked two ways, because either alone can be fooled: the DOM is
 * inspected across a change with fake timers advanced far past any plausible
 * tween, and the stylesheet is read to confirm the only animated property is
 * opacity.
 */

afterEach(cleanup);

const money = (v: number) => formatMoney(v);
const text = (el: HTMLElement) => el.textContent ?? "";

describe("a changed figure shows exactly two values, both of them true", () => {
  it("renders the old and the new, and nothing in between", () => {
    const { container, rerender } = render(<Figure value={0} format={money} />);
    expect(text(container)).toBe("$0.00");

    rerender(<Figure value={418_200} format={money} />);

    const strings = [...container.querySelectorAll("span span")].map((n) => n.textContent);
    expect(strings.sort()).toEqual(["$0.00", "$4,182.00"]);
    // Not $1,730.41, not $2,908.00 — no value that was never real.
    expect(text(container)).not.toMatch(/\$[123],[0-9]/);
  });

  it("shows no intermediate value at any point on a timeline", () => {
    vi.useFakeTimers();
    try {
      const { container, rerender } = render(<Figure value={0} format={money} />);
      rerender(<Figure value={418_200} format={money} />);
      const seen = new Set<string>();
      // Far past any tween anyone would write. A count-up implementation
      // would have deposited dozens of distinct strings by 2000ms.
      for (let t = 0; t < 2000; t += 16) {
        vi.advanceTimersByTime(16);
        for (const n of container.querySelectorAll("span span")) {
          seen.add(n.textContent ?? "");
        }
      }
      expect([...seen].sort()).toEqual(["$0.00", "$4,182.00"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the outgoing copy is hidden from screen readers", () => {
    const { container, rerender } = render(<Figure value={100} format={money} />);
    rerender(<Figure value={200} format={money} />);
    const out = container.querySelector(".figure-out");
    expect(out).not.toBeNull();
    expect(out?.getAttribute("aria-hidden")).toBe("true");
    // ...and the incoming one is not, or the change would be silent.
    expect(container.querySelector(".figure-in")?.hasAttribute("aria-hidden")).toBe(false);
  });

  it("drops the outgoing copy when its animation ends", () => {
    const { container, rerender } = render(<Figure value={100} format={money} />);
    rerender(<Figure value={200} format={money} />);
    const out = container.querySelector(".figure-out") as HTMLElement;
    // fireEvent, not dispatchEvent: the handler sets state, and React needs
    // that wrapped in act() or the re-render never happens and the test
    // measures the frame before the one it means to.
    fireEvent.animationEnd(out);
    expect(container.querySelector(".figure-out")).toBeNull();
    expect(text(container)).toBe("$2.00");
  });

  it("re-rendering with the SAME value does not start a cross-fade", () => {
    const { container, rerender } = render(<Figure value={500} format={money} />);
    rerender(<Figure value={500} format={money} />);
    expect(container.querySelector(".figure-out")).toBeNull();
    expect(text(container)).toBe("$5.00");
  });

  it("handles a rapid second change without stranding a third copy", () => {
    const { container, rerender } = render(<Figure value={1} format={money} />);
    rerender(<Figure value={2} format={money} />);
    rerender(<Figure value={3} format={money} />);
    // At most one outgoing and one incoming, ever.
    expect(container.querySelectorAll(".figure-out")).toHaveLength(1);
    expect(container.querySelectorAll(".figure-in")).toHaveLength(1);
    expect(container.querySelector(".figure-in")?.textContent).toBe("$0.03");
  });
});

describe("announcement", () => {
  it("is off by default — a list of figures must not announce as one sentence", () => {
    const { container } = render(<Figure value={1} format={money} />);
    expect((container.firstElementChild as HTMLElement).hasAttribute("aria-live")).toBe(false);
  });

  it("is polite when the figure is the answer to something the user did", () => {
    render(<Figure value={1} format={money} live />);
    expect(screen.getByText("$0.01").closest("[aria-live]")?.getAttribute("aria-live")).toBe(
      "polite"
    );
  });
});

// The stylesheet half of this contract — that the only animated property
// is opacity, that the figure is tabular, and that the outgoing copy cannot
// affect layout — is asserted in src/styles/__tests__/stylesheet.rules.test.ts,
// which runs in the node environment where a file path is a file path.
