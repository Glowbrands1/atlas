import { desc, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  accountBalances,
  financeAccounts,
  financeTransactions,
} from "@/db/schema";
import {
  latestBalances,
  netWorth,
  type Account,
  type Balance,
  type Holding,
  type NetWorth,
  type Transaction,
} from "@/lib/finances";

/**
 * Server-side reads for /finances.
 *
 * The hazard to know about: every function here holds a live database
 * handle, and importing one from a client component does not fail loudly —
 * the bundler traces the database client into the browser bundle and the
 * build SUCCEEDS. The usual guard is `import "server-only"`, which turns
 * that into a build error. It is not used here because it is a dependency
 * this project does not have and this rebuild is not adding one. So the
 * guard is a convention instead: this module is imported by page.tsx and
 * the route handler, both of which run on the server, and by nothing else.
 * If that ever stops being true, add the package.
 *
 * Everything returned is a PLAIN SERIALISABLE OBJECT with the shapes
 * lib/finances.ts declares. No drizzle rows cross the boundary: a row type
 * changes when a column is added, and a client component that named it
 * starts failing for reasons that have nothing to do with the client.
 */

/** How much TRANSACTION history the page loads. Six months is what the chart draws. */
const WINDOW_DAYS = 190;

/**
 * "YYYY-MM-DD" for N days ago, computed on a UTC clock and formatted by
 * hand. Not toISOString().slice(0,10) on a local Date — that mixes a local
 * clock with a UTC render and lands a day early or late depending on the
 * hour it runs.
 */
function isoDaysAgo(days: number): string {
  const ms = Date.now() - days * 86_400_000;
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export interface FinancesSnapshot {
  accounts: Account[];
  /**
   * Latest balance per account id — resolved here so the client re-derives
   * nothing. An account with NO key in this map has never been measured, or
   * was last measured outside any window; the view must render that as
   * "not measured", never as $0.00.
   */
  balances: Record<number, number>;
  transactions: Transaction[];
  holdings: Holding[];
  netWorth: NetWorth;
  currency: string;
  /** True when the tables exist but hold nothing, which is a real first-run state. */
  empty: boolean;
  /**
   * The tables could not be read at all — most often because the migration
   * has not been applied. Distinct from `empty`, which requires the query to
   * have SUCCEEDED and found nothing.
   */
  unavailable: boolean;
}

export async function loadFinances(): Promise<FinancesSnapshot> {
  try {
    return await readFinances();
  } catch (err) {
    // The first-run case: the migration has not been applied, so the tables
    // do not exist and the query throws. Without this the page 500s and the
    // panel explaining how to run the migration is unreachable — it only
    // rendered once you no longer needed it.
    console.error("finances: could not read", err);
    return {
      accounts: [],
      balances: {},
      transactions: [],
      holdings: [],
      netWorth: { assetCents: 0, liabilityCents: 0, netCents: 0 },
      currency: "USD",
      empty: true,
      unavailable: true,
    };
  }
}

async function readFinances(): Promise<FinancesSnapshot> {
  const since = isoDaysAgo(WINDOW_DAYS);

  const [accountRows, balanceRows, latestRows, txRows, holdingRowsRaw] = await Promise.all([
    db
      .select()
      .from(financeAccounts)
      // Open accounts first, then closed ones. `ORDER BY closed_at` does NOT
      // do that: closed_at is NULL for an open account and Postgres sorts
      // NULLS LAST by default, so the obvious spelling puts closed accounts
      // at the TOP. Sort on the predicate instead, which says what is meant.
      .orderBy(sql`(${financeAccounts.closedAt} IS NULL) DESC`, financeAccounts.id),
    // Windowed: this feeds the history/series only.
    db.select().from(accountBalances).where(gte(accountBalances.asOf, since)),
    /*
     * The latest balance per account, with NO window on it.
     *
     * The windowed query above cannot answer this. An account measured
     * quarterly, or one that went dormant, has no row inside 190 days — so
     * it dropped out of the balance map, out of net worth, and rendered as a
     * confident $0.00 in the accounts list. Missing data presented as a
     * settled zero is the exact failure this page is written against, and it
     * made the headline total quietly short by that account's real balance.
     *
     * DISTINCT ON is Postgres-specific and exact: one row per account, the
     * newest as_of, no window function and no second round trip.
     */
    db.execute<{ account_id: number; as_of: string; balance_cents: string | number }>(
      sql`SELECT DISTINCT ON (account_id) account_id, as_of, balance_cents
          FROM account_balances
          ORDER BY account_id, as_of DESC`
    ),
    db
      .select()
      .from(financeTransactions)
      .where(gte(financeTransactions.postedAt, since))
      .orderBy(desc(financeTransactions.postedAt), desc(financeTransactions.id)),
    // Only the most recent as-of per symbol would need a window function;
    // the seeded data carries one date, and holdingRows() sorts what arrives.
    /*
     * s11 - the LATEST snapshot per position, not every row ever written.
     *
     * This was `select().from(holdingsTable)` with no filter, which was
     * correct while holdings were seeded once. The daily importer writes one
     * row per symbol per DAY (that is what the unique index is scoped to, and
     * it is how price history accumulates), so the unfiltered read would have
     * shown every position once per day it had been held - a portfolio that
     * silently triples over a long weekend, with a net worth to match.
     *
     * DISTINCT ON per (account, symbol) ordered by as_of DESC takes each
     * position's most recent row. Postgres-specific, and this app is
     * Postgres-only. A sold-out position simply stops appearing in new
     * snapshots and ages out on its own.
     */
    db.execute<{
      account_id: number;
      symbol: string;
      name: string;
      quantity: string;
      cost_basis_cents: string | number;
      market_value_cents: string | number;
      as_of: string;
    }>(
      sql`SELECT DISTINCT ON (account_id, symbol)
                 account_id, symbol, name, quantity,
                 cost_basis_cents, market_value_cents, as_of
          FROM finance_holdings
          ORDER BY account_id, symbol, as_of DESC`
    ),
  ]);

  const accounts: Account[] = accountRows.map((a) => ({
    id: a.id,
    name: a.name,
    institution: a.institution,
    kind: a.kind,
    currency: a.currency,
    // A Date does not survive the server/client boundary as a Date. Sent as
    // an ISO string, and the lib only ever asks whether it is truthy.
    closedAt: a.closedAt ? a.closedAt.toISOString() : null,
  }));

  const balances: Balance[] = balanceRows.map((b) => ({
    accountId: b.accountId,
    asOf: b.asOf,
    balanceCents: b.balanceCents,
  }));

  const transactions: Transaction[] = txRows.map((t) => ({
    id: t.id,
    accountId: t.accountId,
    postedAt: t.postedAt,
    description: t.description,
    merchant: t.merchant,
    category: t.category,
    amountCents: t.amountCents,
    pending: t.pending,
    reviewed: t.reviewed,
  }));

  // A raw query, so the columns are snake_case and bigint arrives as a
  // string. Parsed once, here, for the same reason the balances are.
  const holdings: Holding[] = Array.from(holdingRowsRaw as Iterable<{
    account_id: number;
    symbol: string;
    name: string;
    quantity: string;
    cost_basis_cents: string | number;
    market_value_cents: string | number;
    as_of: string;
  }>).map((h) => ({
    accountId: Number(h.account_id),
    symbol: h.symbol,
    name: h.name ?? "",
    quantity: h.quantity,
    costBasisCents: Number(h.cost_basis_cents),
    marketValueCents: Number(h.market_value_cents),
    asOf: h.as_of,
  }));

  // The unwindowed latest balance per account. bigint comes back from a raw
  // query as a string, so it is parsed once, here.
  const latestBalanceRows: Balance[] = Array.from(latestRows as Iterable<{
    account_id: number;
    as_of: string;
    balance_cents: string | number;
  }>).map((r) => ({
    accountId: Number(r.account_id),
    asOf: String(r.as_of).slice(0, 10),
    balanceCents: Number(r.balance_cents),
  }));

  const latest = latestBalances(latestBalanceRows);
  const balanceByAccount: Record<number, number> = {};
  for (const [accountId, b] of latest) balanceByAccount[accountId] = b.balanceCents;

  const openAccounts = accounts.filter((a) => !a.closedAt);
  const currencies = [...new Set(openAccounts.map((a) => a.currency))];

  return {
    accounts,
    balances: balanceByAccount,
    transactions,
    holdings,
    // Net worth is computed from the UNWINDOWED balances, so a dormant
    // account still counts. It is the headline number on the page.
    netWorth: netWorth(accounts, latestBalanceRows),
    /*
     * Mixed currencies are a real thing and this page STILL does not handle
     * them — netWorth() sums cents across accounts with no rate, so dollars
     * and euros would be added and the total stamped with one symbol. What
     * changed here is only that the symbol is taken from an OPEN account
     * rather than whatever happened to sort first (which, before the
     * ordering fix above, was a CLOSED one).
     *
     * KNOWN LIMITATION, stated rather than hidden: if `currencies.length > 1`
     * the total is wrong, and no amount of labelling fixes that. Converting
     * needs a rate with a date on it, which is a separate decision.
     */
    currency: openAccounts[0]?.currency ?? accounts[0]?.currency ?? "USD",
    empty: accountRows.length === 0,
    unavailable: false,
  };
}

/**
 * Flip one transaction's reviewed flag.
 *
 * Scoped as narrowly as it can be: one boolean, on one row, by id. Nothing
 * on this page can change an amount, a date or a category, because a
 * finances page that can quietly rewrite an amount is a finances page whose
 * totals cannot be trusted afterwards.
 */
export async function setTransactionReviewed(
  id: number,
  reviewed: boolean
): Promise<boolean> {
  if (!Number.isInteger(id) || id <= 0) return false;
  const updated = await db
    .update(financeTransactions)
    .set({ reviewed })
    .where(eq(financeTransactions.id, id))
    .returning({ id: financeTransactions.id });
  return updated.length === 1;
}
