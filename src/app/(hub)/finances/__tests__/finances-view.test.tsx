// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Same preamble as ui.test.tsx: pin NODE_ENV before react loads, or the
// production build's missing act() kills the suite on Vercel's prebuild.
(process.env as { NODE_ENV?: string }).NODE_ENV = "test";
const { act, cleanup, fireEvent, render, screen, within } = await import(
  "@testing-library/react"
);

import { EMPTY_FILTER, type Account, type Holding, type Transaction } from "@/lib/finances";
const { default: FinancesView } = await import("../finances-view");

/**
 * The finances workspace, mounted.
 *
 * finances.test.ts proves the arithmetic. This proves the three things only
 * a mounted component can be wrong about:
 *
 *   1. Cross-filtering. Clicking a bar must narrow the LIST and leave the
 *      CHART intact — a chart that collapses to the bar you clicked has
 *      destroyed the comparison it existed to show.
 *   2. The URL. A filtered view has to survive a refresh and a back button,
 *      so the filter is in the query string and popstate is honoured.
 *   3. Rule 8. A row whose reviewed flag is in flight must not MOVE. That is
 *      asserted by comparing row order before and after, which is the only
 *      way to catch an implementation that re-sorts on optimistic state.
 */

const accounts: Account[] = [
  { id: 1, name: "Everyday Checking", institution: "Northgate", kind: "checking", currency: "USD", closedAt: null },
  { id: 2, name: "Rainy Day", institution: "Northgate", kind: "savings", currency: "USD", closedAt: null },
  { id: 3, name: "Blue Card", institution: "Meridian", kind: "credit", currency: "USD", closedAt: null },
];

const balances = { 1: 412_300, 2: 1_850_000, 3: -124_000 };

const transactions: Transaction[] = [
  { id: 1, accountId: 1, postedAt: "2026-08-20", description: "Rent", merchant: "Landlord", category: "housing", amountCents: -180_000, pending: false, reviewed: false },
  { id: 2, accountId: 1, postedAt: "2026-08-20", description: "Coffee", merchant: "Bluepost Roasters", category: "dining", amountCents: -650, pending: false, reviewed: false },
  { id: 3, accountId: 3, postedAt: "2026-08-19", description: "Groceries", merchant: "Fielder's Market", category: "groceries", amountCents: -8_400, pending: false, reviewed: true },
  { id: 4, accountId: 1, postedAt: "2026-08-18", description: "Paycheck", merchant: "Employer", category: "income", amountCents: 520_000, pending: false, reviewed: false },
  { id: 5, accountId: 3, postedAt: "2026-08-18", description: "Dinner", merchant: "Trattoria Uno", category: "dining", amountCents: -6_200, pending: false, reviewed: false },
  { id: 6, accountId: 1, postedAt: "2026-08-17", description: "Move to savings", merchant: "Internal", category: "transfer", amountCents: -200_000, pending: false, reviewed: false },
];

const holdings: Holding[] = [
  { accountId: 2, symbol: "BRDX", name: "Broad Market Index", quantity: "12.5", costBasisCents: 900_000, marketValueCents: 1_100_000, asOf: "2026-08-20" },
];

const netWorth = { assetCents: 2_262_300, liabilityCents: 124_000, netCents: 2_138_300 };

function mount(props: Partial<Parameters<typeof FinancesView>[0]> = {}) {
  return render(
    <FinancesView
      accounts={accounts}
      balances={balances}
      transactions={transactions}
      holdings={holdings}
      netWorth={netWorth}
      currency="USD"
      filter={EMPTY_FILTER}
      {...props}
    />
  );
}

/**
 * Description cells of the TRANSACTIONS table, in order. The thing rule 8
 * protects. Scoped to that table on purpose: holdings rows carry the same
 * class, and a helper that swept both up would report "nothing moved" while
 * a row moved past a boundary it never crosses.
 */
function rowOrder(): string[] {
  const table = screen.getByRole("table", { name: /Transactions, newest first/ });
  return [...table.querySelectorAll(".fin-desc b")].map((n) => n.textContent ?? "");
}

const bar = (label: string) =>
  screen.getByRole("button", { name: new RegExp(`^${label},`) });

beforeEach(() => {
  window.history.replaceState(null, "", "/finances");
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/finances");
});

describe("what the page shows", () => {
  it("lists every account with its balance", () => {
    const { container } = mount();
    const cards = [...container.querySelectorAll(".fin-account")].map((c) => c.textContent);
    expect(cards.some((t) => t?.includes("Everyday Checking"))).toBe(true);
    expect(screen.getByText("$4,123.00")).toBeTruthy();
    // A liability reads as a negative balance, the same direction as every
    // other "you have less" number in the system.
    expect(screen.getByText("-$1,240.00")).toBeTruthy();
  });

  it("charts spending only — no transfers, no income", () => {
    mount();
    expect(bar("Housing")).toBeTruthy();
    expect(bar("Dining")).toBeTruthy();
    expect(bar("Groceries")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Transfer,/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Income,/ })).toBeNull();
  });

  it("puts the amount in each bar's accessible name, because a length is not readable", () => {
    mount();
    expect(bar("Housing").getAttribute("aria-label")).toBe(
      "Housing, $1,800.00, 92.2% of spending"
    );
  });

  it("marks incoming money with a sign as well as a colour", () => {
    mount();
    // Colour alone fails for a colour-blind reader and in greyscale.
    expect(screen.getByText("+$5,200.00")).toBeTruthy();
  });

  it("shows the transactions newest first, grouped by day", () => {
    mount();
    // Two pairs share a date, and the tie-break is id DESCENDING — most
    // recently recorded first — so Coffee (2) precedes Rent (1) and
    // Dinner (5) precedes Paycheck (4).
    // Pinned because an unstable comparator reshuffles rows on re-render,
    // which reads as the page moving under the reader's finger.
    expect(rowOrder()).toEqual([
      "Coffee",
      "Rent",
      "Groceries",
      "Dinner",
      "Paycheck",
      "Move to savings",
    ]);
    expect(screen.getByText("Aug 20, 2026")).toBeTruthy();
  });
});

describe("cross-filtering from the chart", () => {
  it("narrows the list to the category clicked", () => {
    mount();
    fireEvent.click(bar("Dining"));
    expect(rowOrder()).toEqual(["Coffee", "Dinner"]);
  });

  it("LEAVES EVERY BAR ON THE CHART, dimming the others", () => {
    mount();
    fireEvent.click(bar("Dining"));
    // The comparison is the whole reason the chart exists. Collapsing to one
    // bar throws it away and leaves no way back except a Clear control.
    expect(bar("Housing")).toBeTruthy();
    expect(bar("Groceries")).toBeTruthy();
    expect(bar("Dining").getAttribute("aria-pressed")).toBe("true");
    expect(bar("Housing").getAttribute("aria-pressed")).toBe("false");
    const list = document.querySelector(".fin-bars");
    expect(list?.getAttribute("data-has-selection")).toBe("true");
  });

  it("puts the filter in the URL", () => {
    mount();
    fireEvent.click(bar("Dining"));
    expect(window.location.search).toBe("?category=dining");
  });

  it("clicking the same bar again clears the filter", () => {
    mount();
    fireEvent.click(bar("Dining"));
    fireEvent.click(bar("Dining"));
    expect(rowOrder()).toHaveLength(6);
    expect(window.location.search).toBe("");
  });

  it("combines with an account filter, and both chips clear independently", () => {
    mount();
    fireEvent.click(bar("Dining"));
    fireEvent.click(screen.getByRole("button", { name: /Blue Card/ }));
    expect(rowOrder()).toEqual(["Dinner"]);
    expect(window.location.search).toBe("?category=dining&account=3");

    fireEvent.click(screen.getByRole("button", { name: /Clear category filter/ }));
    expect(window.location.search).toBe("?account=3");
    expect(rowOrder()).toEqual(["Groceries", "Dinner"]);
  });

  it("starts filtered when the URL says so — no unfiltered first paint", () => {
    mount({ filter: { category: "dining", accountId: null, query: "" } });
    expect(rowOrder()).toEqual(["Coffee", "Dinner"]);
  });

  it("honours the back button", () => {
    mount();
    fireEvent.click(bar("Dining"));
    expect(rowOrder()).toEqual(["Coffee", "Dinner"]);
    // jsdom does not run history traversal, so the URL is restored and the
    // event fired the way a real back would deliver it.
    act(() => {
      window.history.replaceState(null, "", "/finances");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(rowOrder()).toHaveLength(6);
  });

  it("says so when a filter matches nothing, rather than showing a blank card", () => {
    mount({ filter: { category: "health", accountId: null, query: "" } });
    expect(screen.getByText(/Nothing matches this filter/)).toBeTruthy();
  });
});

describe("the total that answers the click", () => {
  it("cross-fades between two true values and shows nothing in between", () => {
    const { container } = mount();
    fireEvent.click(bar("Dining"));
    const figures = [...container.querySelectorAll(".fin-stat .figure")].map(
      (f) => [...f.querySelectorAll("span")].map((s) => s.textContent)
    );
    const spendFigure = figures[1];
    // $1,953 -> $69 (both rounded to whole dollars for the headline).
    expect(spendFigure).toContain("$69");
    expect(spendFigure).toContain("$1,953");
    expect(spendFigure).toHaveLength(2);
  });

  it("announces the filtered total politely", () => {
    const { container } = mount();
    const live = container.querySelectorAll("[aria-live='polite']");
    expect(live).toHaveLength(1);
  });
});

describe("rule 8 — optimistic state is non-spatial", () => {
  it("the row does not move while the save is in flight", async () => {
    let release!: () => void;
    const onReview = vi.fn(
      () => new Promise<void>((resolve) => { release = resolve; })
    );
    mount({ onReview });

    const before = rowOrder();
    const target = screen.getByRole("button", { name: "Mark Coffee reviewed" });

    await act(async () => { fireEvent.click(target); });

    // The value changed immediately, in place...
    expect(target.getAttribute("aria-pressed")).toBe("true");
    // ...the row is flagged unconfirmed by opacity alone...
    expect(target.closest("tr")?.getAttribute("data-pending")).toBe("true");
    // ...and NOTHING moved. This is the assertion that catches an
    // implementation which re-sorts or regroups on optimistic state.
    expect(rowOrder()).toEqual(before);
    expect(rowOrder().indexOf("Coffee")).toBe(before.indexOf("Coffee"));

    await act(async () => { release(); await Promise.resolve(); });

    // Confirmation releases the opacity and moves nothing.
    expect(target.closest("tr")?.hasAttribute("data-pending")).toBe(false);
    expect(target.getAttribute("aria-pressed")).toBe("true");
    expect(rowOrder()).toEqual(before);
  });

  it("a failure KEEPS the user's change and marks the row", async () => {
    const onReview = vi.fn(() => Promise.reject(new Error("500")));
    mount({ onReview });
    const before = rowOrder();
    const target = screen.getByRole("button", { name: "Mark Coffee reviewed" });

    await act(async () => { fireEvent.click(target); });

    const row = target.closest("tr") as HTMLElement;
    expect(row.getAttribute("data-failed")).toBe("true");
    // Not reverted. A value that snaps back with no explanation reads as the
    // click never registering, and people click again.
    expect(target.getAttribute("aria-pressed")).toBe("true");
    expect(within(row).getByRole("status").textContent).toMatch(/Could not save/);
    // Even a failure does not move the row.
    expect(rowOrder()).toEqual(before);
  });

  it("clicking twice returns to the original value", async () => {
    const onReview = vi.fn(() => Promise.resolve());
    mount({ onReview });
    const target = screen.getByRole("button", { name: "Mark Coffee reviewed" });

    await act(async () => { fireEvent.click(target); });
    expect(target.getAttribute("aria-pressed")).toBe("true");
    await act(async () => { fireEvent.click(target); });
    expect(target.getAttribute("aria-pressed")).toBe("false");

    expect(onReview.mock.calls).toEqual([[2, true], [2, false]]);
  });

  it("a row already reviewed on the server shows as reviewed", () => {
    mount();
    expect(
      screen.getByRole("button", { name: "Mark Groceries reviewed" }).getAttribute("aria-pressed")
    ).toBe("true");
  });
});

describe("holdings", () => {
  it("shows value and gain, with a sign attribute rather than colour alone", () => {
    const { container } = mount();
    expect(screen.getByText("BRDX")).toBeTruthy();
    expect(screen.getByText("$11,000")).toBeTruthy();
    const gain = container.querySelector(".fin-gain") as HTMLElement;
    expect(gain.getAttribute("data-sign")).toBe("up");
    expect(gain.textContent).toContain("+$2,000");
  });

  it("is omitted entirely when there is nothing to show", () => {
    mount({ holdings: [] });
    expect(screen.queryByText("Holdings")).toBeNull();
  });
});

describe("missing data is never rendered as a settled zero", () => {
  it("an account with no recorded balance says so instead of showing $0.00", () => {
    // The bug: the balance map came from a 190-day window, so a dormant or
    // quarterly-measured account had no entry — and `balances[a.id] ?? 0`
    // rendered that as a confident $0.00, identical to a genuinely empty
    // account, while the headline total was quietly short by its real
    // balance.
    const { container } = mount({ balances: { 1: 412_300, 3: -124_000 } });
    const cards = [...container.querySelectorAll(".fin-account")];
    const rainy = cards.find((c) => c.textContent?.includes("Rainy Day"));
    expect(rainy?.textContent).toContain("not measured");
    expect(rainy?.textContent).not.toContain("$0.00");
    expect(
      rainy?.querySelector("[data-unmeasured='true']")
    ).not.toBeNull();
  });

  it("marks a closed account, which is excluded from the headline total", () => {
    const closed = accounts.map((a) =>
      a.id === 2 ? { ...a, closedAt: "2026-08-01" } : a
    );
    const { container } = mount({ accounts: closed });
    const card = [...container.querySelectorAll(".fin-account")].find((c) =>
      c.textContent?.includes("Rainy Day")
    );
    // Otherwise the visible rows do not sum to net worth and nothing says why.
    expect(card?.textContent).toContain("closed");
  });
});

describe("a filtered view must not make a false statement about income", () => {
  it("keeps Income whole while Spend narrows", () => {
    // Filtering to Dining used to settle Income on $0 — still labelled plain
    // "Income" — which is a false claim about earnings sitting next to a
    // true one. Spend is what the filter is about; income is context.
    // "Income" also appears as a category label in the table, so the stat is
    // located structurally rather than by text.
    const { container } = mount();
    const incomeStat = () =>
      [...container.querySelectorAll(".fin-stat")].find(
        (el) => el.querySelector("dt")?.textContent === "Income"
      )?.textContent;
    const incomeBefore = incomeStat();
    fireEvent.click(bar("Dining"));
    const incomeAfter = incomeStat();
    expect(incomeAfter).toBe(incomeBefore);
    expect(incomeAfter).toContain("$5,200");
    // ...and the spend figure DID change, so the test is not just asserting
    // that nothing happened.
    expect(screen.getByText("Spend, filtered")).toBeTruthy();
  });
});

describe("recovering from a failed write", () => {
  async function failOnce() {
    const onReview = vi.fn<(id: number, reviewed: boolean) => Promise<void>>();
    onReview.mockRejectedValueOnce(new Error("500"));
    onReview.mockResolvedValue(undefined);
    mount({ onReview });
    const toggle = screen.getByRole("button", { name: "Mark Coffee reviewed" });
    await act(async () => { fireEvent.click(toggle); });
    return { onReview, toggle };
  }

  it("offers Retry and Dismiss, which did not exist at all before", async () => {
    const { toggle } = await failOnce();
    const row = toggle.closest("tr") as HTMLElement;
    expect(row.getAttribute("data-failed")).toBe("true");
    expect(within(row).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Dismiss" })).toBeTruthy();
  });

  it("Retry re-sends the value that FAILED, not its opposite", async () => {
    const { onReview, toggle } = await failOnce();
    const row = toggle.closest("tr") as HTMLElement;
    await act(async () => {
      fireEvent.click(within(row).getByRole("button", { name: "Retry" }));
    });
    expect(onReview.mock.calls).toEqual([[2, true], [2, true]]);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.closest("tr")?.hasAttribute("data-failed")).toBe(false);
  });

  it("the toggle stays a toggle on a failed row — it flips from what is shown", async () => {
    // A control that renders as ON and does not turn OFF when clicked makes
    // every click unpredictable. Retrying is the other button's job.
    const { onReview, toggle } = await failOnce();
    await act(async () => { fireEvent.click(toggle); });
    expect(onReview.mock.calls[1]).toEqual([2, false]);
  });

  it("Dismiss drops the local override and falls back to the server value", async () => {
    const { toggle } = await failOnce();
    const row = toggle.closest("tr") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Dismiss" }));
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.closest("tr")?.hasAttribute("data-failed")).toBe(false);
  });

  it("the row never moves through any of it", async () => {
    const { toggle } = await failOnce();
    const order = rowOrder();
    const row = toggle.closest("tr") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Dismiss" }));
    expect(rowOrder()).toEqual(order);
  });
});

describe("two clicks on one row", () => {
  it("an older response cannot report a newer click as saved", async () => {
    // Without a per-click sequence the FIRST request resolving clears the
    // pending marker while the second is still in flight, so the row reads
    // as saved when nothing has confirmed it.
    const resolvers: Array<() => void> = [];
    const onReview = vi.fn(
      () => new Promise<void>((resolve) => resolvers.push(resolve))
    );
    mount({ onReview });
    const toggle = screen.getByRole("button", { name: "Mark Coffee reviewed" });

    await act(async () => { fireEvent.click(toggle); });
    await act(async () => { fireEvent.click(toggle); });
    expect(onReview.mock.calls).toEqual([[2, true], [2, false]]);

    // The OLDER request answers first.
    await act(async () => { resolvers[0](); await Promise.resolve(); });
    expect(toggle.closest("tr")?.getAttribute("data-pending")).toBe("true");

    await act(async () => { resolvers[1](); await Promise.resolve(); });
    expect(toggle.closest("tr")?.hasAttribute("data-pending")).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });
});
