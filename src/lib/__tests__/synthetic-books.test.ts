import { describe, it, expect } from "vitest";
import { generateBooks } from "../synthetic-books";
import {
  ACCOUNT_KINDS,
  CATEGORIES,
  isLiability,
  isSpendCategory,
  latestBalances,
  netWorth,
  spendByCategory,
  totalSpend,
  type Account,
  type Balance,
  type Transaction,
} from "../finances";

/**
 * The seed data, checked as a fixture rather than trusted as one.
 *
 * Two separate jobs here.
 *
 * FIRST, the money invariants. Seed data is what every screenshot, demo and
 * manual sanity check is read from, so a float or a flipped sign in here
 * does not look like a bug — it looks like the app being wrong, and it gets
 * chased in the wrong file for an hour.
 *
 * SECOND, the edge-case coverage. lib/finances.ts has rules for refunds,
 * transfers, pending rows, closed accounts and losing holdings. Rules with
 * no data behind them are rules nobody has ever seen work. These assertions
 * fail if a future tidy-up quietly removes the awkward rows, which is
 * exactly what a tidy-up does.
 *
 * All of it is only meaningful because the generator is deterministic. A
 * property test against Math.random() passes on the days it happens to.
 */

const books = generateBooks();

const asAccounts = (): Account[] =>
  books.accounts.map((a, i) => ({
    id: i + 1,
    name: a.name,
    institution: a.institution,
    kind: a.kind,
    currency: "USD",
    closedAt: a.closedAt,
  }));

const keyToId = new Map(books.accounts.map((a, i) => [a.key, i + 1]));

const asBalances = (): Balance[] =>
  books.balances.map((b) => ({
    accountId: keyToId.get(b.accountKey) as number,
    asOf: b.asOf,
    balanceCents: b.balanceCents,
  }));

const asTransactions = (): Transaction[] =>
  books.transactions.map((t, i) => ({
    id: i + 1,
    accountId: keyToId.get(t.accountKey) as number,
    postedAt: t.postedAt,
    description: t.description,
    merchant: t.merchant,
    category: t.category,
    amountCents: t.amountCents,
    pending: t.pending,
    reviewed: t.reviewed,
  }));

describe("determinism", () => {
  it("the same seed produces byte-identical books", () => {
    expect(JSON.stringify(generateBooks(7))).toBe(JSON.stringify(generateBooks(7)));
  });

  it("a different seed produces different books", () => {
    // Otherwise the seed argument is decorative and every "same seed" test
    // above is vacuously true.
    expect(JSON.stringify(generateBooks(1))).not.toBe(JSON.stringify(generateBooks(2)));
  });

  it("produces books of a realistic size", () => {
    expect(books.accounts.length).toBeGreaterThanOrEqual(6);
    expect(books.balances.length).toBeGreaterThan(100);
    expect(books.transactions.length).toBeGreaterThan(300);
    expect(books.holdings.length).toBeGreaterThanOrEqual(6);
  });
});

describe("money is an integer number of cents, everywhere", () => {
  it("no balance, amount, cost basis or market value is fractional", () => {
    for (const b of books.balances) expect(Number.isInteger(b.balanceCents)).toBe(true);
    for (const t of books.transactions) expect(Number.isInteger(t.amountCents)).toBe(true);
    for (const h of books.holdings) {
      expect(Number.isInteger(h.costBasisCents)).toBe(true);
      expect(Number.isInteger(h.marketValueCents)).toBe(true);
    }
  });

  it("no amount is zero — a zero-dollar transaction is a data bug, not a row", () => {
    for (const t of books.transactions) expect(t.amountCents).not.toBe(0);
  });
});

describe("sign is stored, not applied at render", () => {
  it("income always arrives positive", () => {
    const income = books.transactions.filter((t) => t.category === "income");
    expect(income.length).toBeGreaterThan(0);
    for (const t of income) expect(t.amountCents).toBeGreaterThan(0);
  });

  it("liability balances are negative, on every dated point", () => {
    const liabilityKeys = new Set(
      books.accounts.filter((a) => isLiability(a.kind)).map((a) => a.key)
    );
    expect(liabilityKeys.size).toBeGreaterThan(0);
    for (const b of books.balances) {
      if (liabilityKeys.has(b.accountKey)) expect(b.balanceCents).toBeLessThanOrEqual(0);
    }
  });

  it("spending is overwhelmingly negative, with a handful of refunds", () => {
    const spendRows = books.transactions.filter((t) => isSpendCategory(t.category));
    const positives = spendRows.filter((t) => t.amountCents > 0);
    expect(spendRows.length).toBeGreaterThan(100);
    // Refunds exist...
    expect(positives.length).toBeGreaterThanOrEqual(3);
    // ...and are the exception, not a sign convention that got inverted.
    expect(positives.length).toBeLessThan(spendRows.length * 0.05);
  });
});

describe("dates are calendar strings, never Date objects", () => {
  const ISO = /^\d{4}-\d{2}-\d{2}$/;

  it("every stored date is a well-formed YYYY-MM-DD", () => {
    for (const b of books.balances) expect(b.asOf).toMatch(ISO);
    for (const t of books.transactions) expect(t.postedAt).toMatch(ISO);
    for (const h of books.holdings) expect(h.asOf).toMatch(ISO);
    for (const a of books.accounts) {
      if (a.closedAt !== null) expect(a.closedAt).toMatch(ISO);
    }
  });

  it("every date is real — no month 13, no day 32", () => {
    // Hand-rolled date arithmetic overflows silently; this is what catches it.
    const dates = [
      ...books.balances.map((b) => b.asOf),
      ...books.transactions.map((t) => t.postedAt),
    ];
    for (const d of dates) {
      const [y, m, day] = d.split("-").map(Number);
      expect(m).toBeGreaterThanOrEqual(1);
      expect(m).toBeLessThanOrEqual(12);
      expect(day).toBeGreaterThanOrEqual(1);
      // Round-tripping through UTC catches Feb 30 and the like.
      const utc = new Date(Date.UTC(y, m - 1, day));
      expect(utc.getUTCMonth()).toBe(m - 1);
      expect(utc.getUTCDate()).toBe(day);
    }
  });

  it("spans roughly six months, ending at the intended date", () => {
    const END = "2026-08-24";
    const txDates = books.transactions.map((t) => t.postedAt).sort();
    expect(txDates[0]).toBe("2026-03-02");
    // Transactions stop a day short of the window end, which is what real
    // books look like — nothing has posted for today yet.
    expect(txDates[txDates.length - 1] <= END).toBe(true);
    expect(txDates[txDates.length - 1] >= "2026-08-22").toBe(true);
  });

  it("every OPEN account has a balance dated at the end of the window", () => {
    // This is the assertion that matters, and the one a "roughly six months"
    // check would have missed: an account whose newest balance is three
    // weeks old contributes a stale number to net worth, and net worth is
    // the headline figure. Nothing on the page would say so.
    const END = "2026-08-24";
    const latestByKey = new Map<string, string>();
    for (const b of books.balances) {
      const seen = latestByKey.get(b.accountKey);
      if (!seen || b.asOf > seen) latestByKey.set(b.accountKey, b.asOf);
    }
    for (const a of books.accounts) {
      if (a.closedAt) {
        // A closed account stops being measured when it closes, and does not
        // pretend to a balance after that date.
        expect(latestByKey.get(a.key)).toBe(a.closedAt);
        continue;
      }
      expect(latestByKey.get(a.key), `stale balance for ${a.name}`).toBe(END);
    }
  });

  it("holdings are all priced as of the same day", () => {
    // Mixing as-of dates in one holdings table silently sums a portfolio
    // across time, and the total is a number that was never true.
    expect([...new Set(books.holdings.map((h) => h.asOf))]).toEqual(["2026-08-24"]);
  });
});

describe("the edge cases the library has rules for actually exist", () => {
  it("covers every account kind, and includes a closed account", () => {
    const kinds = new Set(books.accounts.map((a) => a.kind));
    for (const k of ACCOUNT_KINDS) expect(kinds).toContain(k);
    expect(books.accounts.some((a) => a.closedAt !== null)).toBe(true);
  });

  it("has pending rows, and only near the end", () => {
    const pending = books.transactions.filter((t) => t.pending);
    expect(pending.length).toBeGreaterThanOrEqual(3);
    // A pending row from four months ago is not pending, it is stuck.
    for (const t of pending) expect(t.postedAt >= "2026-08-17").toBe(true);
  });

  it("has both reviewed and unreviewed rows", () => {
    expect(books.transactions.some((t) => t.reviewed)).toBe(true);
    expect(books.transactions.some((t) => !t.reviewed)).toBe(true);
  });

  it("has transfers, so the exclusion rule has data behind it", () => {
    expect(books.transactions.some((t) => t.category === "transfer")).toBe(true);
  });

  it("has at least one holding at a LOSS as well as gains", () => {
    expect(books.holdings.some((h) => h.marketValueCents < h.costBasisCents)).toBe(true);
    expect(books.holdings.some((h) => h.marketValueCents > h.costBasisCents)).toBe(true);
  });

  it("uses only categories the library knows about", () => {
    const known = new Set(CATEGORIES.map((c) => c.id));
    for (const t of books.transactions) expect(known).toContain(t.category);
  });
});

describe("it holds no credential and names nothing real", () => {
  it("carries no field or value that looks like a secret", () => {
    // The schema has no column for one; this catches a value smuggled into a
    // description or an institution name.
    const blob = JSON.stringify(books);
    for (const pattern of [
      /sk-[A-Za-z0-9]{16,}/, // API keys
      /\b\d{9,}\b/, // account / routing numbers
      /password|passcode|secret|api[_-]?key|bearer/i,
    ]) {
      expect(blob).not.toMatch(pattern);
    }
  });
});

describe("the library reads it without producing anything absurd", () => {
  it("computes a net worth that matches an independent roll-up", () => {
    // `assets - liabilities === net` is what netWorth RETURNS, so asserting
    // it proves nothing. This rolls the same numbers up a different way:
    // straight from the books, by account kind, using the latest balance.
    const accounts = asAccounts();
    const n = netWorth(accounts, asBalances());
    const latest = latestBalances(asBalances());

    let assets = 0;
    let liabilities = 0;
    for (const a of accounts) {
      if (a.closedAt) continue;
      const cents = latest.get(a.id)?.balanceCents;
      if (cents === undefined) continue;
      if (isLiability(a.kind)) liabilities += -cents;
      else assets += cents;
    }
    expect(n.assetCents).toBe(assets);
    expect(n.liabilityCents).toBe(liabilities);
    expect(n.netCents).toBe(assets - liabilities);
    expect(n.assetCents).toBeGreaterThan(0);
    expect(n.liabilityCents).toBeGreaterThan(0);
  });

  it("gives every open account a resolvable latest balance", () => {
    const latest = latestBalances(asBalances());
    for (const a of asAccounts()) {
      if (a.closedAt) continue;
      expect(latest.has(a.id), `no balance for ${a.name}`).toBe(true);
    }
  });

  it("produces a spend chart with several categories and a matching total", () => {
    const txs = asTransactions();
    const rows = spendByCategory(txs);
    expect(rows.length).toBeGreaterThanOrEqual(5);
    // totalSpend IS spendByCategory(...).reduce(...), so comparing the two
    // is a tautology. Recompute from the raw transactions instead, applying
    // the exclusion rules by hand.
    const expected = -txs
      .filter((t) => !t.pending && isSpendCategory(t.category))
      .reduce((sum, t) => sum + t.amountCents, 0);
    expect(totalSpend(txs)).toBe(expected);
    // Every bar is a positive magnitude, and they come out largest first.
    for (const r of rows) expect(r.cents).toBeGreaterThan(0);
    expect(rows.map((r) => r.cents)).toEqual([...rows.map((r) => r.cents)].sort((a, b) => b - a));
  });

  it("never lets a transfer reach the spend chart", () => {
    expect(spendByCategory(asTransactions()).map((r) => r.categoryId)).not.toContain("transfer");
  });
});
