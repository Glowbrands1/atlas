// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(process.env as { NODE_ENV?: string }).NODE_ENV = "test";

vi.mock("next/navigation", () => ({ usePathname: () => "/settings" }));

const { act, cleanup, render, screen } = await import("@testing-library/react");
const { SECTIONS } = await import("../sections");

const { default: OverviewView } = await import("../overview-view");
const { default: VoiceView } = await import("../voice/voice-view");
const { default: BrainsView } = await import("../brains/brains-view");
const { default: KnowledgeView } = await import("../knowledge/knowledge-view");
const { default: MoneyView } = await import("../money/money-view");
const { default: IntegrationsView } = await import("../integrations/integrations-view");
const { default: DevicesView } = await import("../devices/devices-view");
const { default: SecurityView } = await import("../security/security-view");
const { default: AppearanceView } = await import("../appearance/appearance-view");

/**
 * Nine rooms, mounted against a server that answers NOTHING.
 *
 * This is the test the tab version could not have had, and the one whose
 * absence cost the most: seven tabs lived in one component, six of them
 * unmounted at any moment, so a crash in the Money tab was invisible until
 * somebody clicked Money. Here each room is a module and each is mounted on
 * its own.
 *
 * Every fetch REJECTS on purpose. First paint with no data is the state a
 * cold load actually starts in and the state a Vercel cold start can sit in
 * for a second, and it is where "render 0 for a number nobody has sent yet"
 * lives. A room that throws here throws for the Owner on a slow morning.
 */

const ROOMS: [string, () => React.ReactElement][] = [
  ["Overview", () => <OverviewView />],
  ["Voice", () => <VoiceView />],
  ["Brains", () => <BrainsView />],
  ["Knowledge", () => <KnowledgeView />],
  ["Money", () => <MoneyView />],
  ["Integrations", () => <IntegrationsView />],
  ["Devices", () => <DevicesView />],
  ["Security", () => <SecurityView />],
  ["Appearance", () => <AppearanceView />],
];

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("no server in this test")))
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("every room", () => {
  it("covers exactly the rooms the rail advertises", () => {
    // Pinned so a tenth room cannot be added without being smoke-tested.
    expect(ROOMS.map(([label]) => label).sort()).toEqual(SECTIONS.map((s) => s.label).sort());
  });

  for (const [label, mount] of ROOMS) {
    it(`${label} renders its own heading with no data at all`, async () => {
      await act(async () => {
        render(mount());
      });
      // Each room states which room it is. The old tab version had one <h1>
      // that said "Settings" no matter which of the seven you were looking at.
      expect(screen.getByRole("heading", { level: 2, name: label })).toBeTruthy();
    });
  }
});

describe("no room invents a number it has not been sent", () => {
  it("Overview shows an em dash, never a zero, for a figure still in flight", async () => {
    await act(async () => {
      render(<OverviewView />);
    });
    // "0 brains online" is an outage. A pending request is not. Rendering
    // the second as the first is a page inventing an outage.
    const brains = screen.getByText("Brains online").closest(".set-tile");
    expect(brains?.querySelector("dd")?.textContent).toBe("—");
  });

  it("Knowledge shows an em dash, never a zero, for its counts", async () => {
    await act(async () => {
      render(<KnowledgeView />);
    });
    const counts = [...document.querySelectorAll(".set-count dd")].map((n) => n.textContent);
    expect(counts).toEqual(["—", "—", "—"]);
  });
});

describe("no room renders a colour as its only signal", () => {
  it("gives every toned element a text or shape form as well", async () => {
    // The rule, enforced on the markup rather than only in the stylesheet.
    // .set-value and .set-status-line print a mark from CSS; a pill and a
    // callout carry a word. All that can be checked here is that a toned
    // element is never empty of text — which is the failure mode: an icon or
    // a bare tinted dot standing in for a state.
    for (const [, mount] of ROOMS) {
      cleanup();
      await act(async () => {
        render(mount());
      });
      const toned = [...document.querySelectorAll("[data-tone]")];
      for (const el of toned) {
        expect(
          (el.textContent ?? "").trim().length,
          `a toned element rendered with no words: ${el.className}`
        ).toBeGreaterThan(0);
      }
    }
  });
});
