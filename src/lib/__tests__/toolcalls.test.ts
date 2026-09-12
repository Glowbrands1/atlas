import { describe, it, expect } from "vitest";
import { recordToolCall, describeToolCall, RESULT_GIST } from "../toolcalls";

/**
 * a.86 - the record under a reply has to be small, honest about failure,
 * and readable by a person. Three properties, pinned.
 */
describe("recordToolCall", () => {
  it("keeps the input, trims the result to a gist, rounds the time", () => {
    const big = "x".repeat(RESULT_GIST * 3);
    const c = recordToolCall("check_inbox", { max: 5 }, big, 1234.6);
    expect(c.input).toEqual({ max: 5 });
    expect(c.result.length).toBe(RESULT_GIST + 1);
    expect(c.result.endsWith("…")).toBe(true);
    expect(c.ms).toBe(1235);
    expect(c.ok).toBe(true);
  });
  it("reads ok:false and error as failure, plain text as success", () => {
    expect(recordToolCall("x", {}, JSON.stringify({ ok: false }), 1).ok).toBe(false);
    expect(recordToolCall("x", {}, JSON.stringify({ error: "no" }), 1).ok).toBe(false);
    expect(recordToolCall("x", {}, JSON.stringify({ ok: true, n: 3 }), 1).ok).toBe(true);
    expect(recordToolCall("x", {}, "done", 1).ok).toBe(true);
  });
  it("never stores a whole file from propose_edit", () => {
    const c = recordToolCall("propose_edit", { path: "a.ts", content: "y".repeat(5000) }, "{}", 1);
    expect(String(c.input.content).length).toBeLessThan(700);
    expect(String(c.input.content)).toContain("5000 chars");
    expect(c.input.path).toBe("a.ts");
  });
  it("never reports negative time", () => {
    expect(recordToolCall("x", {}, "", -5).ms).toBe(0);
  });
});

describe("describeToolCall", () => {
  it("speaks plainly about the common tools", () => {
    expect(describeToolCall({ name: "check_inbox", input: {}, ok: true })).toBe("Checked the inbox");
    expect(describeToolCall({ name: "add_schedule_event", input: { title: "Dentist" }, ok: true })).toBe(
      "Added to calendar “Dentist”"
    );
    expect(describeToolCall({ name: "remember_fact", input: { content: "the Owner likes tea" }, ok: true })).toBe(
      "Remembered “the Owner likes tea”"
    );
    expect(describeToolCall({ name: "queue_message", input: { channel: "text", body: "hi" }, ok: true })).toBe(
      "Texted you “hi”"
    );
    expect(
      describeToolCall({ name: "queue_message", input: { channel: "email-work", to: "john@x.com", subject: "Quote" }, ok: true })
    ).toBe("Emailed john@x.com “Quote”");
  });
  it("marks a failure and never hides an unknown tool", () => {
    expect(describeToolCall({ name: "check_inbox", input: {}, ok: false })).toBe("Checked the inbox — failed");
    expect(describeToolCall({ name: "some_new_tool", input: {}, ok: true })).toBe("some new tool");
  });
  it("truncates long titles instead of spilling them", () => {
    const long = "a".repeat(200);
    expect(describeToolCall({ name: "add_schedule_event", input: { title: long }, ok: true }).length).toBeLessThan(90);
  });
});
