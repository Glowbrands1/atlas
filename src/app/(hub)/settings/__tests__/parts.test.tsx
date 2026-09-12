// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

(process.env as { NODE_ENV?: string }).NODE_ENV = "test";

const { cleanup, render, screen } = await import("@testing-library/react");
const { Callout, Card, Meter, Pill, Row, Rows, Tile, Tiles } = await import("../parts");

afterEach(cleanup);

/**
 * The workspace's primitives, and the two rules they are the enforcement
 * point for.
 *
 * RULE: STATUS IS NEVER COLOUR ALONE. A component test can prove a word is
 * present; it cannot prove a CSS ::before mark renders, because jsdom has no
 * layout — and it cannot even READ the stylesheet, because jsdom's
 * import.meta.url is an http URL that node:fs will not open. So the rule is
 * checked from both ends and in two files: the markup here, the stylesheet
 * in sections.test.ts, which runs under node. Either half alone passes while
 * the rule is broken.
 *
 * RULE: A LENGTH IS NOT A FIGURE. A bar is unreadable to a screen reader and
 * unreliable on a greyscale print, so every meter carries the real number in
 * its accessible name.
 */
describe("Row", () => {
  it("renders label and value", () => {
    render(
      <Rows>
        <Row label="Plan" value="Creator" />
      </Rows>
    );
    expect(screen.getByText("Plan")).toBeTruthy();
    expect(screen.getByText("Creator")).toBeTruthy();
  });

  it("carries the tone as data, so CSS can add the mark", () => {
    render(
      <Rows>
        <Row label="Usable right now" value="no — out of credits" tone="warn" />
      </Rows>
    );
    const value = screen.getByText("no — out of credits");
    expect(value.getAttribute("data-tone")).toBe("warn");
    // The words already say it. The tone is the second signal.
    expect(value.textContent).toMatch(/out of credits/);
  });

  it("sets no tone attribute at all when there is no state to report", () => {
    render(
      <Rows>
        <Row label="Stack" value="Next.js" />
      </Rows>
    );
    expect(screen.getByText("Next.js").hasAttribute("data-tone")).toBe(false);
  });
});

describe("Meter", () => {
  it("states the figure in its accessible name, because a length is not one", () => {
    render(<Meter fraction={0.42} label="42% of the monthly allowance remains" />);
    expect(screen.getByRole("img", { name: /42% of the monthly allowance remains/ })).toBeTruthy();
  });

  it("clamps rather than drawing past its track", () => {
    const { container } = render(<Meter fraction={2.5} label="over" />);
    expect((container.querySelector(".set-meter-fill") as HTMLElement).style.width).toBe("100%");
  });

  it("clamps a negative fraction to zero rather than to a negative width", () => {
    const { container } = render(<Meter fraction={-0.3} label="under" />);
    expect((container.querySelector(".set-meter-fill") as HTMLElement).style.width).toBe("0%");
  });
});

describe("Tile", () => {
  it("puts the value before the caption, and titles it for the truncated case", () => {
    render(
      <Tiles>
        <Tile caption="Latest deploy" value="READY · 4f1c9ab" />
      </Tiles>
    );
    const dd = screen.getByText("READY · 4f1c9ab");
    expect(dd.tagName).toBe("DD");
    // The tile truncates with an ellipsis; the full value stays reachable.
    expect(dd.getAttribute("title")).toBe("READY · 4f1c9ab");
  });
});

describe("Pill and Callout", () => {
  it("a pill always carries words", () => {
    render(<Pill tone="ok">key present</Pill>);
    expect(screen.getByText("key present")).toBeTruthy();
  });

  it("a toned callout states what the tone means", () => {
    render(
      <Callout tone="danger" word="Blocked">
        the format does not match
      </Callout>
    );
    expect(screen.getByText(/Blocked/)).toBeTruthy();
  });
});

describe("Card", () => {
  it("labels its section with its own heading", () => {
    // A landmark with no name is a landmark a screen-reader user has to
    // enter to identify.
    render(
      <Card title="The fence" labelledBy="set-fence-h">
        <p>body</p>
      </Card>
    );
    expect(screen.getByRole("region", { name: "The fence" })).toBeTruthy();
  });
});
