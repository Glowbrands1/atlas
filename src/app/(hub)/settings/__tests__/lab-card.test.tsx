// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

(process.env as { NODE_ENV?: string }).NODE_ENV = "test";

const { act, cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { default: LabCard } = await import("../voice/lab-card");
const { CLIENT_RATE, formatMismatches } = await import("../voice/constants");
import type { ElConfig } from "../types";

afterEach(cleanup);

const agent: ElConfig = {
  model: "eleven_flash_v2_5",
  outputFormat: "pcm_24000",
  stability: 0.5,
  similarity: 0.8,
  speed: 1,
  expressive: true,
  firstMessage: "Morning.",
  eagerness: "eager",
  softTimeout: { timeout_seconds: 3, message: "One moment" },
};

const applyBtn = () => screen.getByRole("button", { name: /Apply to the agent/ });
const formatSelect = () => screen.getByLabelText(/Audio format/) as HTMLSelectElement;

/**
 * The voice lab is the only card in the workspace that writes to a third
 * party, and its worst mistake is INAUDIBLE from this page: picking an
 * output format the browser does not decode at makes her play back slow and
 * low on every call, and nothing errors.
 *
 * So the guard is tested as a refusal, not as a warning. A warning is
 * something a person clicks past; refusing the click is the only version
 * that holds at 1am.
 */
describe("the sample-rate guard", () => {
  it("knows which formats disagree with what the app decodes", () => {
    expect(formatMismatches("pcm_24000")).toBe(false);
    expect(formatMismatches("pcm_16000")).toBe(true);
    expect(formatMismatches("pcm_22050")).toBe(true);
    expect(CLIENT_RATE).toBe(24000);
  });

  it("refuses the apply — it does not merely warn about it", async () => {
    const apply = vi.fn(async () => ({ ok: true }));
    render(<LabCard cfg={agent} onApplied={() => {}} apply={apply} />);

    expect((applyBtn() as HTMLButtonElement).disabled).toBe(false);

    await act(async () => {
      fireEvent.change(formatSelect(), { target: { value: "pcm_16000" } });
    });

    expect((applyBtn() as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.click(applyBtn());
    });
    expect(apply).not.toHaveBeenCalled();
  });

  it("says what is wrong in words, not only in colour", () => {
    render(<LabCard cfg={agent} onApplied={() => {}} apply={async () => ({ ok: true })} />);
    act(() => {
      fireEvent.change(formatSelect(), { target: { value: "pcm_16000" } });
    });
    // The tone is --danger; the sentence is the signal that survives a
    // greyscale print and a colour-blind reader.
    expect(screen.getByText(/Blocked/)).toBeTruthy();
    expect(screen.getByText(/does not match/)).toBeTruthy();
  });

  it("lets a matching format through, carrying what the form says", async () => {
    // The payload is captured rather than read off mock.calls: an inline
    // `vi.fn(async () => ...)` infers an empty parameter tuple, so indexing
    // it is a type error and widening it loses the check entirely.
    let sent: Record<string, unknown> | null = null;
    const apply = async (payload: Record<string, unknown>) => {
      sent = payload;
      return { ok: true };
    };
    render(<LabCard cfg={agent} onApplied={() => {}} apply={apply} />);
    await act(async () => {
      fireEvent.click(applyBtn());
    });
    expect(sent).toMatchObject({
      op: "apply",
      format: "pcm_24000",
      model: "eleven_flash_v2_5",
      firstMessage: "Morning.",
    });
  });
});

describe("what the lab reports back", () => {
  it("renders a refusal AS a refusal — never as a success", async () => {
    // The failure this catches: a non-2xx that resolves quietly renders as
    // "Applied", and the Owner walks away believing the agent changed.
    const apply = vi.fn(async () => ({ ok: false, status: 422 }));
    render(<LabCard cfg={agent} onApplied={() => {}} apply={apply} />);
    await act(async () => {
      fireEvent.click(applyBtn());
    });
    expect(screen.getByRole("status").textContent).toMatch(/refused the change \(422\)/);
  });

  it("renders an unreachable agent as unreachable", async () => {
    const apply = vi.fn(async () => {
      throw new Error("network");
    });
    render(<LabCard cfg={agent} onApplied={() => {}} apply={apply} />);
    await act(async () => {
      fireEvent.click(applyBtn());
    });
    expect(screen.getByRole("status").textContent).toMatch(/Could not reach the agent/);
  });

  it("tells the room to reload only after a write has settled", async () => {
    const onApplied = vi.fn();
    render(
      <LabCard cfg={agent} onApplied={onApplied} apply={async () => ({ ok: true })} />
    );
    await act(async () => {
      fireEvent.click(applyBtn());
    });
    expect(onApplied).toHaveBeenCalledTimes(1);
  });
});

describe("seeding from the live agent", () => {
  it("shows what the agent is actually set to, not the defaults", () => {
    render(<LabCard cfg={agent} onApplied={() => {}} apply={async () => ({ ok: true })} />);
    expect((screen.getByLabelText(/Speech model/) as HTMLSelectElement).value).toBe(
      "eleven_flash_v2_5"
    );
    expect((screen.getByLabelText(/She opens the call with/) as HTMLInputElement).value).toBe(
      "Morning."
    );
  });

  it("does not overwrite what you are typing when nothing has reloaded", () => {
    // The form re-seeds on a NEW configuration object, not on every render.
    // Re-seeding per render is how a poll erases a half-typed sentence.
    const { rerender } = render(
      <LabCard cfg={agent} onApplied={() => {}} apply={async () => ({ ok: true })} />
    );
    const input = screen.getByLabelText(/She opens the call with/) as HTMLInputElement;
    act(() => {
      fireEvent.change(input, { target: { value: "Ready when you are." } });
    });
    rerender(<LabCard cfg={agent} onApplied={() => {}} apply={async () => ({ ok: true })} />);
    expect((screen.getByLabelText(/She opens the call with/) as HTMLInputElement).value).toBe(
      "Ready when you are."
    );
  });

  it("survives an agent that could not be read", () => {
    // cfg is null before the first response and after a failed one. The lab
    // still renders, with its own defaults, rather than blanking the room.
    render(<LabCard cfg={null} onApplied={() => {}} apply={async () => ({ ok: true })} />);
    expect(applyBtn()).toBeTruthy();
    expect(formatSelect().value).toBe("pcm_24000");
  });
});
