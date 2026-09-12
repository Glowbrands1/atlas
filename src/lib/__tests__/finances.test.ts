import { describe, it, expect } from "vitest";
import {
  ACCOUNT_KINDS,
  CATEGORIES,
  EMPTY_FILTER,
  categoryLabel,
  filterToQuery,
  filterTransactions,
  formatCompact,
  formatDay,
  formatMonth,
  formatMoney,
  groupByDate,
  holdingRows,
  isFiltered,
  isLiability,
  isSpendCategory,
  latestBalances,
  monthOf,
  monthsPresent,
  netWorth,
  netWorthSeries,
  parseFilter,
  pendingCount,
  share,
  sortTransactions,
  spendByCategory,
  toggleAccount,
  toggleCategory,
  totalIncome,
  totalSpend,
  type Account,
  type Balance,
  type Transaction,
} from "../finances";

/**
 * The failure mode this suite exists for is not a crash. A finances page
 * that crashes gets fixed the same hour. A finances page with a total that
 * is 4% low renders beautifully, deploys, and is BELIEVED — for months.
 *
 * So the assertions here are mostly about sign, exclusion and division:
 * refunds, transfers, pending rows, and every place something is divided by
 * something that can be zero.
 */

const acct = (over: Partial<Account> & { id: number; kind: string }): Account => ({
  name: `Account ${over.id}`,
  institution: "Synthetic Bank",
  currency: "USD",
  closedAt: null,
  ...over,
});

let nextTxId = 1;
const tx = (over: Partial<Transaction> = {}): Transaction => ({
  id: over.id ?? nextTxId++,
  accountId: 1,
  postedAt: "2026-08-01",
  description: "Thing",
  merchant: "Merchant",
  category: "shopping",
  amountCents: -1000,
  pending: false,
  reviewed: false,
  ...over,
});

// ── Formatting ───────────────────────────────────────────────────────

describe("formatMoney — the only place a decimal point exists", () => {
  it("renders cents as dollars, with the separator", () => {
    expect(formatMoney(418200)).toBe("$4,182.00");
    expect(formatMoney(0)).toBe("$0.00");
    expect(formatMoney(5)).toBe("$0.05");
    expect(formatMoney(-124000)).toBe("-$1,240.00");
  });

  it("never emits NaN onto a page about money", () => {
    // Intl happily prints "$NaN". On a finances page that is the single most
    // alarming string a user can be shown, and it always comes from
    // arithmetic upstream rather than from the formatter.
    expect(formatMoney(Number.NaN)).toBe("$0.00");
    expect(formatMoney(Number.POSITIVE_INFINITY)).toBe("$0.00");
    expect(formatMoney(undefined as unknown as number)).toBe("$0.00");
  });

  it("rounds rather than truncating a fractional cent", () => {
    expect(formatMoney(1000.6)).toBe("$10.01");
    expect(formatMoney(1000.4)).toBe("$10.00");
  });

  it("whole drops the cents; signed marks a positive", () => {
    expect(formatMoney(418250, { whole: true })).toBe("$4,183");
    expect(formatMoney(4200, { signed: true })).toBe("+$42.00");
    expect(formatMoney(-4200, { signed: true })).toBe("-$42.00");
    expect(formatMoney(0, { signed: true })).toBe("$0.00"); // zero is not positive
  });

  it("honours a currency other than dollars", () => {
    expect(formatMoney(1000, { currency: "EUR" })).toBe("€10.00");
  });
});

describe("formatCompact", () => {
  it("stays exact below $1,000 and abbreviates above it", () => {
    expect(formatCompact(42000)).toBe("$420");
    expect(formatCompact(1_250_00)).toBe("$1.3K");
    expect(formatCompact(1_100_000_00)).toBe("$1.1M");
  });
});

describe("share — the division that produces NaN%", () => {
  it("computes a percentage to one place", () => {
    expect(share(25, 100)).toBe(25);
    expect(share(1, 3)).toBe(33.3);
  });
  it("returns 0 rather than NaN or Infinity when the whole is empty", () => {
    expect(share(10, 0)).toBe(0);
    expect(share(0, 0)).toBe(0);
    expect(share(Number.NaN, 100)).toBe(0);
    expect(share(10, Number.NaN)).toBe(0);
  });
});

// ── Account kinds ────────────────────────────────────────────────────

describe("liability is a kind, not a stored flag", () => {
  it("cards and loans are liabilities; nothing else is", () => {
    expect(isLiability("credit")).toBe(true);
    expect(isLiability("loan")).toBe(true);
    for (const k of ACCOUNT_KINDS) {
      if (k !== "credit" && k !== "loan") expect(isLiability(k)).toBe(false);
    }
  });
  it("an unknown kind is not a liability", () => {
    expect(isLiability("crypto")).toBe(false);
  });
});

// ── Balances ─────────────────────────────────────────────────────────

describe("latestBalances", () => {
  const balances: Balance[] = [
    { accountId: 1, asOf: "2026-08-01", balanceCents: 100 },
    { accountId: 1, asOf: "2026-08-20", balanceCents: 300 },
    { accountId: 1, asOf: "2026-08-09", balanceCents: 200 },
    { accountId: 2, asOf: "2026-08-05", balanceCents: 50 },
  ];

  it("takes the most recent row per account", () => {
    const latest = latestBalances(balances);
    expect(latest.get(1)?.balanceCents).toBe(300);
    expect(latest.get(2)?.balanceCents).toBe(50);
  });

  it("compares dates as strings — no Date is ever constructed", () => {
    // "2026-08-09" vs "2026-08-20": lexical order is the real order for
    // zero-padded ISO dates, which is exactly why that format is stored.
    // Parsing these into Date objects is how a balance moves a day west of
    // Greenwich.
    const latest = latestBalances([
      { accountId: 9, asOf: "2026-12-31", balanceCents: 1 },
      { accountId: 9, asOf: "2027-01-01", balanceCents: 2 },
    ]);
    expect(latest.get(9)?.balanceCents).toBe(2);
  });

  it("is empty for no input", () => {
    expect(latestBalances([]).size).toBe(0);
  });
});

describe("netWorth", () => {
  const accounts = [
    acct({ id: 1, kind: "checking" }),
    acct({ id: 2, kind: "savings" }),
    acct({ id: 3, kind: "credit" }),
    acct({ id: 4, kind: "loan" }),
  ];
  const balances: Balance[] = [
    { accountId: 1, asOf: "2026-08-20", balanceCents: 500_000 },
    { accountId: 2, asOf: "2026-08-20", balanceCents: 1_200_000 },
    { accountId: 3, asOf: "2026-08-20", balanceCents: -124_000 },
    { accountId: 4, asOf: "2026-08-20", balanceCents: -1_800_000 },
  ];

  it("reports liabilities as a positive magnitude", () => {
    const n = netWorth(accounts, balances);
    expect(n.assetCents).toBe(1_700_000);
    expect(n.liabilityCents).toBe(1_924_000); // positive, not -1_924_000
    expect(n.netCents).toBe(-224_000);
  });

  it("agrees with the totals computed independently, by kind", () => {
    // NOT `assets - liabilities === net`. netWorth RETURNS that expression,
    // so asserting it restates the implementation and cannot fail — a 4%-low
    // liability total passes it happily. This recomputes both sides from the
    // fixture by a different route.
    const n = netWorth(accounts, balances);
    const byKind = (kinds: string[]) =>
      balances
        .filter((b) => kinds.includes(accounts.find((a) => a.id === b.accountId)!.kind))
        .reduce((sum, b) => sum + b.balanceCents, 0);

    expect(n.assetCents).toBe(byKind(["checking", "savings", "brokerage", "retirement"]));
    expect(n.liabilityCents).toBe(-byKind(["credit", "loan"]));
    expect(n.netCents).toBe(byKind(ACCOUNT_KINDS as unknown as string[]));
  });

  it("skips closed accounts and accounts with no balance at all", () => {
    const withClosed = [
      ...accounts,
      acct({ id: 5, kind: "savings", closedAt: new Date("2026-01-01") }),
      acct({ id: 6, kind: "checking" }), // never measured
    ];
    const more: Balance[] = [
      ...balances,
      { accountId: 5, asOf: "2026-08-20", balanceCents: 9_999_999 },
    ];
    expect(netWorth(withClosed, more)).toEqual(netWorth(accounts, balances));
  });

  it("is all zeroes for an empty hub rather than throwing", () => {
    expect(netWorth([], [])).toEqual({ assetCents: 0, liabilityCents: 0, netCents: 0 });
  });
});

describe("netWorthSeries carries balances forward", () => {
  const accounts = [acct({ id: 1, kind: "checking" }), acct({ id: 2, kind: "credit" })];

  it("does not drop an account on a date it was not measured", () => {
    // The naive version sums only rows dated exactly today, which draws a
    // sawtooth: on 08-02 account 1 vanishes and the total halves.
    const series = netWorthSeries(accounts, [
      { accountId: 1, asOf: "2026-08-01", balanceCents: 100_000 },
      { accountId: 2, asOf: "2026-08-02", balanceCents: -20_000 },
      { accountId: 1, asOf: "2026-08-03", balanceCents: 110_000 },
    ]);
    expect(series).toEqual([
      { asOf: "2026-08-01", netCents: 100_000 },
      { asOf: "2026-08-02", netCents: 80_000 },
      { asOf: "2026-08-03", netCents: 90_000 },
    ]);
  });

  it("comes out in date order regardless of input order", () => {
    const series = netWorthSeries(accounts, [
      { accountId: 1, asOf: "2026-08-03", balanceCents: 3 },
      { accountId: 1, asOf: "2026-08-01", balanceCents: 1 },
      { accountId: 1, asOf: "2026-08-02", balanceCents: 2 },
    ]);
    expect(series.map((p) => p.asOf)).toEqual(["2026-08-01", "2026-08-02", "2026-08-03"]);
    expect(series.map((p) => p.netCents)).toEqual([1, 2, 3]);
  });

  it("excludes a closed account from every point, not just the last", () => {
    const series = netWorthSeries(
      [accounts[0], acct({ id: 7, kind: "savings", closedAt: "2026-08-02" })],
      [
        { accountId: 1, asOf: "2026-08-01", balanceCents: 100 },
        { accountId: 7, asOf: "2026-08-01", balanceCents: 5_000 },
      ]
    );
    expect(series).toEqual([{ asOf: "2026-08-01", netCents: 100 }]);
  });

  it("is empty, not a crash, with no balances", () => {
    expect(netWorthSeries(accounts, [])).toEqual([]);
  });
});

// ── Spending: the rules that make a total wrong ──────────────────────

describe("spendByCategory", () => {
  it("sums outflows per category, largest first, as positive magnitudes", () => {
    const rows = spendByCategory([
      tx({ category: "groceries", amountCents: -12_000 }),
      tx({ category: "groceries", amountCents: -8_000 }),
      tx({ category: "dining", amountCents: -30_000 }),
    ]);
    expect(rows).toEqual([
      { categoryId: "dining", label: "Dining", cents: 30_000, count: 1 },
      { categoryId: "groceries", label: "Groceries", cents: 20_000, count: 2 },
    ]);
  });

  it("EXCLUDES transfers — the same money is not spent twice", () => {
    // $2,000 checking -> savings is not a $2,000 expense. A chart that
    // includes it reports a household spending roughly double.
    const rows = spendByCategory([
      tx({ category: "transfer", amountCents: -200_000 }),
      tx({ category: "dining", amountCents: -5_000 }),
    ]);
    expect(rows.map((r) => r.categoryId)).toEqual(["dining"]);
    expect(totalSpend([tx({ category: "transfer", amountCents: -200_000 })])).toBe(0);
  });

  it("EXCLUDES income, which is not a negative expense", () => {
    expect(spendByCategory([tx({ category: "income", amountCents: 500_000 })])).toEqual([]);
  });

  it("EXCLUDES pending rows from a settled total", () => {
    const rows = spendByCategory([
      tx({ category: "dining", amountCents: -5_000 }),
      tx({ category: "dining", amountCents: -9_900, pending: true }),
    ]);
    expect(rows[0].cents).toBe(5_000);
    expect(rows[0].count).toBe(1);
  });

  it("NETS a refund against its category instead of adding to it", () => {
    // The row nobody checks. Sign-flip-at-render implementations turn a
    // -$60 refund into +$60 of spending and the category reads $160.
    const rows = spendByCategory([
      tx({ category: "shopping", amountCents: -10_000 }),
      tx({ category: "shopping", amountCents: 6_000 }), // returned an item
    ]);
    expect(rows).toEqual([
      { categoryId: "shopping", label: "Shopping", cents: 4_000, count: 2 },
    ]);
  });

  it("drops a category whose refunds exceeded its spend", () => {
    // Not negative spending, and not a bar pointing backwards.
    expect(
      spendByCategory([
        tx({ category: "shopping", amountCents: -1_000 }),
        tx({ category: "shopping", amountCents: 5_000 }),
      ])
    ).toEqual([]);
  });

  it("counts an unrecognised category as spending rather than dropping it", () => {
    // Dropping it makes the total too SMALL, and a total that is too small
    // is the one nobody questions.
    const rows = spendByCategory([tx({ category: "typo-here", amountCents: -700 })]);
    expect(rows).toEqual([{ categoryId: "typo-here", label: "Other", cents: 700, count: 1 }]);
  });

  it("breaks ties by label so the order is stable across renders", () => {
    const rows = spendByCategory([
      tx({ category: "utilities", amountCents: -1_000 }),
      tx({ category: "dining", amountCents: -1_000 }),
    ]);
    expect(rows.map((r) => r.label)).toEqual(["Dining", "Utilities"]);
  });

  it("is empty for no transactions", () => {
    expect(spendByCategory([])).toEqual([]);
    expect(totalSpend([])).toBe(0);
  });
});

describe("totalSpend agrees with the chart it sits above", () => {
  it("equals the sum of the bars, exactly", () => {
    const rows = [
      tx({ category: "dining", amountCents: -3_333 }),
      tx({ category: "groceries", amountCents: -6_667 }),
      tx({ category: "transfer", amountCents: -50_000 }),
      tx({ category: "income", amountCents: 900_000 }),
      tx({ category: "dining", amountCents: -1, pending: true }),
    ];
    // Integer cents: the header total and the bars cannot disagree by a
    // rounding cent, because no rounding happens between them.
    expect(totalSpend(rows)).toBe(
      spendByCategory(rows).reduce((s, r) => s + r.cents, 0)
    );
    expect(totalSpend(rows)).toBe(10_000);
  });
});

describe("totalIncome and pendingCount", () => {
  it("counts settled income only", () => {
    expect(
      totalIncome([
        tx({ category: "income", amountCents: 500_000 }),
        tx({ category: "income", amountCents: 100_000, pending: true }),
        tx({ category: "dining", amountCents: -1_000 }),
      ])
    ).toBe(500_000);
  });
  it("counts pending rows whatever their category", () => {
    expect(pendingCount([tx({ pending: true }), tx(), tx({ pending: true })])).toBe(2);
  });
});

describe("category table", () => {
  it("has unique ids and marks exactly income and transfer as non-spend", () => {
    const ids = CATEGORIES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(CATEGORIES.filter((c) => c.excludedFromSpend).map((c) => c.id).sort()).toEqual([
      "income",
      "transfer",
    ]);
  });
  it("labels an unknown id as Other and treats it as spend", () => {
    expect(categoryLabel("nope")).toBe("Other");
    expect(isSpendCategory("nope")).toBe(true);
    expect(isSpendCategory("transfer")).toBe(false);
  });
});

// ── Filtering and the URL ────────────────────────────────────────────

describe("parseFilter — the URL is the state", () => {
  it("reads all three keys", () => {
    const f = parseFilter(new URLSearchParams("category=dining&account=3&q=coffee"));
    expect(f).toEqual({ category: "dining", accountId: 3, query: "coffee" });
  });

  it("accepts Next's searchParams record shape too", () => {
    expect(parseFilter({ category: "dining", account: "3", q: " coffee " })).toEqual({
      category: "dining",
      accountId: 3,
      query: "coffee",
    });
    expect(parseFilter({ category: ["dining", "other"] }).category).toBe("dining");
  });

  it("DROPS a category that matches nothing", () => {
    // A hand-typed or stale URL would otherwise render an empty list with no
    // explanation of why.
    expect(parseFilter(new URLSearchParams("category=zzz")).category).toBeNull();
  });

  it("drops a non-numeric, zero, negative or fractional account id", () => {
    for (const v of ["abc", "0", "-3", "1.5", ""]) {
      expect(parseFilter(new URLSearchParams(`account=${v}`)).accountId).toBeNull();
    }
  });

  it("is the empty filter for an empty URL", () => {
    expect(parseFilter(new URLSearchParams(""))).toEqual(EMPTY_FILTER);
    expect(isFiltered(EMPTY_FILTER)).toBe(false);
  });
});

describe("filterToQuery", () => {
  it("round-trips through parseFilter", () => {
    for (const f of [
      EMPTY_FILTER,
      { category: "dining", accountId: null, query: "" },
      { category: null, accountId: 4, query: "" },
      { category: "housing", accountId: 2, query: "rent" },
    ]) {
      expect(parseFilter(new URLSearchParams(filterToQuery(f)))).toEqual(f);
    }
  });

  it("omits empty keys rather than writing category=", () => {
    expect(filterToQuery(EMPTY_FILTER)).toBe("");
    expect(filterToQuery({ category: "dining", accountId: null, query: "" })).toBe(
      "?category=dining"
    );
  });
});

describe("toggling a chart segment", () => {
  it("selects, then clears when the same one is clicked again", () => {
    // Without the toggle a segment is a one-way door: the only way back to
    // "everything" is a Clear control the user has to go find.
    const once = toggleCategory(EMPTY_FILTER, "dining");
    expect(once.category).toBe("dining");
    expect(toggleCategory(once, "dining").category).toBeNull();
    expect(toggleCategory(once, "housing").category).toBe("housing");
  });

  it("does the same for accounts, and leaves the other keys alone", () => {
    const f = { category: "dining", accountId: null, query: "coffee" };
    const withAccount = toggleAccount(f, 7);
    expect(withAccount).toEqual({ category: "dining", accountId: 7, query: "coffee" });
    expect(toggleAccount(withAccount, 7).accountId).toBeNull();
    expect(toggleAccount(withAccount, 7).category).toBe("dining");
  });
});

describe("filterTransactions", () => {
  const rows = [
    tx({ id: 101, accountId: 1, category: "dining", description: "Blue Bottle", merchant: "Blue Bottle Coffee" }),
    tx({ id: 102, accountId: 2, category: "dining", description: "Trattoria", merchant: "Trattoria Uno" }),
    tx({ id: 103, accountId: 1, category: "housing", description: "Rent", merchant: "Landlord" }),
  ];

  it("filters by category, by account, and by both together", () => {
    expect(filterTransactions(rows, { ...EMPTY_FILTER, category: "dining" }).map((r) => r.id)).toEqual([101, 102]);
    expect(filterTransactions(rows, { ...EMPTY_FILTER, accountId: 1 }).map((r) => r.id)).toEqual([101, 103]);
    expect(
      filterTransactions(rows, { category: "dining", accountId: 1, query: "" }).map((r) => r.id)
    ).toEqual([101]);
  });

  it("searches description and merchant, case-insensitively", () => {
    expect(filterTransactions(rows, { ...EMPTY_FILTER, query: "coffee" }).map((r) => r.id)).toEqual([101]);
    expect(filterTransactions(rows, { ...EMPTY_FILTER, query: "TRATTORIA" }).map((r) => r.id)).toEqual([102]);
  });

  it("returns everything for the empty filter and never mutates the input", () => {
    const before = rows.map((r) => r.id);
    expect(filterTransactions(rows, EMPTY_FILTER)).toHaveLength(3);
    expect(rows.map((r) => r.id)).toEqual(before);
  });
});

describe("sorting and grouping", () => {
  it("sorts newest first, breaking ties by id so a render cannot reshuffle", () => {
    const rows = [
      tx({ id: 1, postedAt: "2026-08-01" }),
      tx({ id: 2, postedAt: "2026-08-03" }),
      tx({ id: 3, postedAt: "2026-08-03" }),
    ];
    expect(sortTransactions(rows).map((r) => r.id)).toEqual([3, 2, 1]);
    // Stability matters: an unstable comparator makes rows swap places on a
    // re-render, which reads as the page moving under the reader's finger.
    expect(sortTransactions(sortTransactions(rows)).map((r) => r.id)).toEqual([3, 2, 1]);
  });

  it("does not mutate its input", () => {
    const rows = [tx({ id: 1, postedAt: "2026-08-01" }), tx({ id: 2, postedAt: "2026-08-05" })];
    sortTransactions(rows);
    expect(rows.map((r) => r.id)).toEqual([1, 2]);
  });

  it("groups into consecutive date runs, newest first", () => {
    const groups = groupByDate([
      tx({ id: 1, postedAt: "2026-08-01" }),
      tx({ id: 2, postedAt: "2026-08-03" }),
      tx({ id: 3, postedAt: "2026-08-03" }),
    ]);
    expect(groups.map((g) => g.date)).toEqual(["2026-08-03", "2026-08-01"]);
    expect(groups[0].rows.map((r) => r.id)).toEqual([3, 2]);
    expect(groupByDate([])).toEqual([]);
  });
});

// ── Holdings ─────────────────────────────────────────────────────────

describe("holdingRows", () => {
  const h = (over: Partial<Parameters<typeof holdingRows>[0][number]> = {}) => ({
    accountId: 1,
    symbol: "VTI",
    name: "Total Market",
    quantity: "10.5",
    costBasisCents: 100_000,
    marketValueCents: 130_000,
    asOf: "2026-08-20",
    ...over,
  });

  it("parses the numeric string once and computes the gain", () => {
    const [row] = holdingRows([h()]);
    expect(row.quantityNumber).toBe(10.5);
    expect(row.gainCents).toBe(30_000);
    expect(row.gainPct).toBe(30);
  });

  it("turns a malformed quantity into 0, never NaN", () => {
    // NaN propagates through every sum it touches and turns a whole column
    // into "NaN" — one bad row poisons the page.
    expect(holdingRows([h({ quantity: "not-a-number" })])[0].quantityNumber).toBe(0);
  });

  it("does not divide by a zero cost basis", () => {
    expect(holdingRows([h({ costBasisCents: 0 })])[0].gainPct).toBe(0);
  });

  it("reports a loss as a negative gain rather than hiding it", () => {
    const [row] = holdingRows([h({ marketValueCents: 60_000 })]);
    expect(row.gainCents).toBe(-40_000);
    expect(row.gainPct).toBe(-40);
  });

  it("sorts by market value, largest first", () => {
    const rows = holdingRows([
      h({ symbol: "A", marketValueCents: 1 }),
      h({ symbol: "B", marketValueCents: 900 }),
      h({ symbol: "C", marketValueCents: 50 }),
    ]);
    expect(rows.map((r) => r.symbol)).toEqual(["B", "C", "A"]);
  });
});

// ── Dates ────────────────────────────────────────────────────────────

describe("formatDay — parsed by hand, on purpose", () => {
  it("formats without constructing a Date", () => {
    expect(formatDay("2026-08-24")).toBe("Aug 24");
    expect(formatDay("2026-01-01", { year: true })).toBe("Jan 1, 2026");
    expect(formatDay("2026-12-31")).toBe("Dec 31");
  });

  it("does not shift a date across a day boundary", () => {
    // new Date("2026-08-24") is UTC midnight; rendered in America/Chicago it
    // prints Aug 23. That is a transaction moving to the wrong day on the
    // page whose only job is saying when things happened.
    const naive = new Date("2026-08-24").toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      timeZone: "America/Chicago",
    });
    expect(naive).toBe("Aug 23"); // the bug, demonstrated
    expect(formatDay("2026-08-24")).toBe("Aug 24"); // and not made
  });

  it("returns anything unparseable unchanged rather than 'Invalid Date'", () => {
    expect(formatDay("")).toBe("");
    expect(formatDay("nope")).toBe("nope");
  });
});

describe("months", () => {
  it("slices the month without a Date, and formats it", () => {
    expect(monthOf("2026-08-24")).toBe("2026-08");
    expect(formatMonth("2026-08")).toBe("Aug 2026");
    expect(formatMonth("bad")).toBe("bad");
  });

  it("lists the distinct months present, newest first", () => {
    expect(
      monthsPresent([
        tx({ postedAt: "2026-08-24" }),
        tx({ postedAt: "2026-07-02" }),
        tx({ postedAt: "2026-08-01" }),
      ])
    ).toEqual(["2026-08", "2026-07"]);
    expect(monthsPresent([])).toEqual([]);
  });
});
