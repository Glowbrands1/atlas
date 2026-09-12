// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(process.env as { NODE_ENV?: string }).NODE_ENV = "test";

const { cleanup, render, screen, waitFor } = await import("@testing-library/react");
const { default: ProjHealth, findingCount, repairLabel } = await import("../projhealth");

/**
 * a.106 - the project health strip (item 5A): one row per project with its
 * light, its finding count and its age, an expandable gate list, and a
 * Check now button. Fed by POST /api/admin/projects {op:"latest"}.
 */

const CHECKS = {
  checks: [
    {
      id: 1,
      project: "Acme",
      startedAt: new Date().toISOString(),
      status: "green",
      gates: [{ id: "site", title: "Live site", status: "pass", findings: [], ms: 120 }],
    },
    {
      id: 2,
      project: "Orion",
      startedAt: new Date().toISOString(),
      status: "red",
      gates: [
        {
          id: "verify",
          title: "Verify suite",
          status: "fail",
          findings: [{ severity: "high", text: "Orion's own verify suite fails.", evidence: "tail here" }],
          ms: 900,
        },
      ],
    },
  ],
};

const REPAIRS = {
  repairs: [
    {
      id: 7,
      project: "Orion",
      code: "orion-verify-fail",
      mode: "proposed",
      status: "queued",
      severity: "high",
      title: "Orion: check-syntax resolves its root as a %20-encoded path",
      diagnosis: "Orion · Verify suite gate (fail) · high: Orion's own verify suite fails.\nNever auto-repaired: a change in the live repo.",
      plan: { kind: "orion-worktree", branch: "atlas/repair-check-syntax-path" },
      result: {},
      root: "",
      next: "On the PC, in orion-live: git merge atlas/repair-check-syntax-path",
      createdAt: new Date().toISOString(),
      appliedAt: null,
    },
    {
      id: 6,
      project: "ATLAS",
      code: "marker-split",
      mode: "auto",
      status: "applied",
      severity: "high",
      title: "2 folders in Atlas carry __CURRENT",
      diagnosis: "d",
      plan: { kind: "markers" },
      result: { renames: [{ from: "05_x__CURRENT", to: "05_x" }], keep: "07_y__CURRENT" },
      root: "",
      next: null,
      createdAt: new Date().toISOString(),
      appliedAt: new Date().toISOString(),
    },
  ],
};

/** a.109: the strip asks for checks AND repairs; answer each by its op. */
const calls: string[] = [];
beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { op: string };
      calls.push(body.op);
      if (body.op === "repairs") return new Response(JSON.stringify(REPAIRS), { status: 200 });
      if (body.op === "apply" || body.op === "revert") return new Response(JSON.stringify({ ok: true }), { status: 200 });
      return new Response(JSON.stringify(CHECKS), { status: 200 });
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ProjHealth", () => {
  it("renders one row per stored check with its light and finding count", async () => {
    render(<ProjHealth />);
    await waitFor(() => expect(screen.getAllByText("Acme")[0]).toBeTruthy());
    expect(screen.getByText("green")).toBeTruthy();
    expect(screen.getByText("red")).toBeTruthy();
    expect(screen.getByText(/no findings/)).toBeTruthy();
    expect(screen.getByText(/1 finding\b/)).toBeTruthy();
  });

  it("expands a row to the gates and their evidence", async () => {
    const { fireEvent } = await import("@testing-library/react");
    render(<ProjHealth />);
    await waitFor(() => expect(screen.getAllByText("Orion")[0]).toBeTruthy());
    fireEvent.click(screen.getAllByText("Orion")[0]);
    expect(screen.getByText("Verify suite")).toBeTruthy();
    expect(screen.getByText(/verify suite fails/)).toBeTruthy();
    expect(screen.getByText(/tail here/)).toBeTruthy();
  });

  it("offers Check now and counts findings correctly", async () => {
    render(<ProjHealth />);
    await waitFor(() => expect(screen.getByText("Check now")).toBeTruthy());
    expect(findingCount(CHECKS.checks[0] as never)).toBe(0);
    expect(findingCount(CHECKS.checks[1] as never)).toBe(1);
  });

  it("lists repairs: a proposed patch with Apply/Decline, an auto repair with Revert", async () => {
    const { fireEvent } = await import("@testing-library/react");
    render(<ProjHealth />);
    await waitFor(() => expect(screen.getByTestId("proj-repairs")).toBeTruthy());
    expect(screen.getByText(/needs your Apply/)).toBeTruthy();
    expect(screen.getByText("fixed by ATLAS")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Apply" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Decline" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revert" })).toBeTruthy();
    fireEvent.click(screen.getByText(/%20-encoded path/));
    expect(screen.getByText(/Never auto-repaired/)).toBeTruthy();
    expect(screen.getByText("atlas/repair-check-syntax-path")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(calls).toContain("apply"));
  });

  it("repairLabel says each state in plain words", () => {
    const base = REPAIRS.repairs[0] as Parameters<typeof repairLabel>[0];
    expect(repairLabel({ ...base, status: "queued", mode: "manual" })).toBe("diagnosed, not touched");
    expect(repairLabel({ ...base, status: "applied_by_owner" })).toBe("applied");
    expect(repairLabel({ ...base, status: "failed" })).toBe("repair failed");
    expect(repairLabel({ ...base, status: "resolved" })).toBe("resolved");
  });
});
