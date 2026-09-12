// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

(process.env as { NODE_ENV?: string }).NODE_ENV = "test";
const { cleanup, render, screen, fireEvent } = await import("@testing-library/react");
const { default: ToolTrail } = await import("../tooltrail");
const { Snippet } = await import("../search");

afterEach(cleanup);

/**
 * a.86 - the two new pieces of chat UI, rendered. ToolTrail's decisions:
 * nothing renders for no tools; the collapsed line names every call; the
 * details are hidden until asked for; a failed call changes the tone.
 */
describe("ToolTrail", () => {
  const tools = [
    { name: "check_inbox", input: { max: 5 }, result: '{"ok":true,"n":3}', ok: true, ms: 812 },
    { name: "add_schedule_event", input: { title: "Dentist" }, result: '{"ok":true}', ok: true, ms: 1500 },
  ];
  it("renders nothing for no tools", () => {
    const { container } = render(<ToolTrail tools={[]} />);
    expect(container.innerHTML).toBe("");
  });
  it("summarises every call on one line and hides the details", () => {
    render(<ToolTrail tools={tools} />);
    const btn = screen.getByRole("button");
    expect(btn.textContent).toContain("Checked the inbox");
    expect(btn.textContent).toContain("Added to calendar “Dentist”");
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Came back")).toBeNull();
  });
  it("expands to the input and the result gist", () => {
    render(<ToolTrail tools={tools} />);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByText("Came back").length).toBe(2);
    expect(screen.getByText(/"max": 5/)).toBeTruthy();
    expect(screen.getByText(/1\.5 s/)).toBeTruthy();
    expect(screen.getByText(/812 ms/)).toBeTruthy();
  });
  it("says failed, in the warning tone", () => {
    render(<ToolTrail tools={[{ ...tools[0], ok: false }]} />);
    const btn = screen.getByRole("button");
    expect(btn.textContent).toContain("failed");
    expect(btn.className).toContain("amber");
  });
});

describe("Snippet", () => {
  it("turns ts_headline markers into <mark> and nothing else into HTML", () => {
    const { container } = render(<Snippet text="see the «dentist» on <b>Tuesday</b>" />);
    expect(container.querySelectorAll("mark").length).toBe(1);
    expect(container.querySelector("mark")?.textContent).toBe("dentist");
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toBe("see the dentist on <b>Tuesday</b>");
  });
});
