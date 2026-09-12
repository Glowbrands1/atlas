"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Figure from "@/components/figure";
import { IconCheck, IconX } from "@/components/icons";
import {
  ACCOUNT_KIND_LABELS,
  categoryLabel,
  filterToQuery,
  filterTransactions,
  formatDay,
  formatMoney,
  groupByDate,
  holdingRows,
  investingSummary,
  isFiltered,
  isLiability,
  parseFilter,
  share,
  spendByCategory,
  toggleAccount,
  toggleCategory,
  totalIncome,
  totalSpend,
  type Account,
  type AccountKind,
  type Filter,
  type Holding,
  type NetWorth,
  type Transaction,
} from "@/lib/finances";
import {
  EMPTY_REVIEWS,
  beginReview,
  dismissReview,
  effectiveReviewed,
  failReview,
  nextValueFor,
  retryValueFor,
  rowState,
  settleReview,
  type ReviewMap,
} from "@/lib/review-state";

export interface FinancesViewProps {
  accounts: Account[];
  /** Latest balance per account id, already resolved on the server. */
  balances: Record<number, number>;
  transactions: Transaction[];
  holdings: Holding[];
  netWorth: NetWorth;
  filter: Filter;
  currency: string;
  /** Injected so the component is testable without a network. */
  onReview?: (id: number, reviewed: boolean) => Promise<void>;
}

/**
 * The finances workspace.
 *
 * FILTERING HAPPENS HERE, NOT ON THE SERVER, and that is a size decision
 * rather than a principle: a few hundred transactions fit in one payload,
 * and filtering them locally makes a chart click instant instead of a
 * round-trip. The URL is still the source of truth — it is updated with
 * history.pushState, so a filtered view survives a refresh, works with the
 * back button and can be pasted to someone. When this list outgrows one
 * payload the filter moves to the query and the URL contract does not
 * change, which is the point of putting it there now.
 *
 * THE CHART DOES NOT FILTER ITSELF. Selecting "Dining" filters the LIST but
 * leaves every bar on the chart, with the others dimmed. A chart that
 * collapses to the single bar you clicked destroys the only thing it was
 * there to show — the comparison — and leaves no way back except a Clear
 * button you have to go find.
 */
export default function FinancesView({
  accounts,
  balances,
  transactions,
  holdings,
  netWorth,
  filter: initialFilter,
  currency,
  onReview,
}: FinancesViewProps) {
  const [filter, setFilter] = useState<Filter>(initialFilter);
  const [reviews, setReviews] = useState<ReviewMap>(EMPTY_REVIEWS);
  // One monotonic counter per row. Responses carry the seq they answer, so a
  // slow first request can no longer clear the marker on a fast second one.
  const seqRef = useRef(new Map<number, number>());

  const apply = useCallback((next: Filter) => {
    setFilter(next);
    // pushState rather than router.push: the data is already here, so a
    // server round-trip would re-fetch every row to change which of them are
    // displayed. The URL still changes and the back button still works.
    if (typeof window !== "undefined") {
      window.history.pushState(null, "", `/finances${filterToQuery(next)}`);
    }
  }, []);

  // Back and forward have to move the filter, or the URL and the page
  // disagree the first time someone uses the button.
  useEffect(() => {
    const onPop = () => setFilter(parseFilter(new URLSearchParams(window.location.search)));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const accountById = useMemo(
    () => new Map(accounts.map((a) => [a.id, a])),
    [accounts]
  );

  // The chart obeys account and search, but NOT the category selection —
  // otherwise clicking a bar leaves a chart with one bar on it.
  const chartRows = useMemo(
    () => spendByCategory(filterTransactions(transactions, { ...filter, category: null })),
    [transactions, filter]
  );

  const listRows = useMemo(
    () => filterTransactions(transactions, filter),
    [transactions, filter]
  );

  const spend = useMemo(() => totalSpend(listRows), [listRows]);
  /*
   * Income is deliberately computed from ALL transactions, not the filtered
   * ones. Filtering to "Dining" would otherwise settle the Income stat on $0
   * — while still labelled plain "Income" — which is a false statement about
   * the Owner's earnings sitting next to a true one. Spend is the figure the
   * filter is about, and it relabels itself; income is context and stays
   * whole.
   */
  const income = useMemo(() => totalIncome(transactions), [transactions]);
  const maxBar = chartRows.length ? chartRows[0].cents : 0;
  const chartTotal = useMemo(
    () => chartRows.reduce((sum, r) => sum + r.cents, 0),
    [chartRows]
  );

  const groups = useMemo(() => groupByDate(listRows), [listRows]);
  const positions = useMemo(() => holdingRows(holdings), [holdings]);
  const investing = useMemo(() => investingSummary(positions), [positions]);
  /*
   * s11 - positions arrive from the daily Brokerage import, and a
   * 70-row table is a wall rather than a view: the reader cannot see the
   * shape of the portfolio without scrolling past most of it. Twelve is
   * enough to show the top by weight; the rest are one click away and the
   * button says how many it is hiding, so nothing is silently omitted.
   */
  const [allPositions, setAllPositions] = useState(false);
  const TOP_N = 12;
  const shownPositions = allPositions ? positions : positions.slice(0, TOP_N);

  /**
   * Send one review write. `value` is decided by the caller — the toggle
   * flips from what is shown, Retry re-sends what failed — so this function
   * never has to guess which of the two a click meant.
   */
  async function sendReview(row: Transaction, next: boolean) {
    const seq = (seqRef.current.get(row.id) ?? 0) + 1;
    seqRef.current.set(row.id, seq);

    // The row's value changes NOW, in place. Nothing moves.
    setReviews((m) => beginReview(m, row.id, next, seq));
    if (!onReview) {
      setReviews((m) => settleReview(m, row.id, seq));
      return;
    }
    try {
      await onReview(row.id, next);
      // Ignored unless this is still the click the row is waiting on.
      setReviews((m) => settleReview(m, row.id, seq));
    } catch {
      setReviews((m) => failReview(m, row.id, seq));
    }
  }

  const filtered = isFiltered(filter);

  return (
    <div className="fin">
      <div className="fin-inner">
        <header className="fin-head">
          <div>
            <h1>Finances</h1>
            <p>
              {accounts.length} accounts · {transactions.length} transactions ·
              synthetic data
            </p>
          </div>
        </header>

        {/* ── Headline ── */}
        <section className="fin-card" aria-label="Summary">
          <dl className="fin-summary">
            <div className="fin-stat fin-stat--lead">
              <dt>Net worth</dt>
              <dd className={netWorth.netCents < 0 ? "fin-negative" : undefined}>
                <Figure
                  value={netWorth.netCents}
                  format={(v) => formatMoney(v, { currency, whole: true })}
                />
              </dd>
              <small>
                {formatMoney(netWorth.assetCents, { currency, whole: true })} assets ·{" "}
                {formatMoney(netWorth.liabilityCents, { currency, whole: true })} owed
              </small>
            </div>
            <div className="fin-stat">
              <dt>{filtered ? "Spend, filtered" : "Spend"}</dt>
              <dd>
                {/* live: this is the number that answers the click. */}
                <Figure
                  value={spend}
                  live
                  format={(v) => formatMoney(v, { currency, whole: true })}
                />
              </dd>
              <small>{listRows.length} transactions</small>
            </div>
            <div className="fin-stat">
              <dt>Income</dt>
              <dd>
                <Figure
                  value={income}
                  format={(v) => formatMoney(v, { currency, whole: true })}
                />
              </dd>
              <small>settled · all accounts</small>
            </div>
          </dl>
        </section>

        {/* ── Accounts ── */}
        <section className="fin-card" aria-labelledby="fin-accounts-h">
          <h2 id="fin-accounts-h">Accounts</h2>
          <div className="fin-accounts">
            {accounts.map((a) => {
              // An account with no entry has never been measured. Rendering
              // that as $0.00 states a balance nobody recorded — and it is
              // the same number a genuinely empty account shows.
              const cents = balances[a.id];
              const measured = typeof cents === "number";
              const closed = Boolean(a.closedAt);
              const on = filter.accountId === a.id;
              return (
                <button
                  key={a.id}
                  type="button"
                  className="fin-account"
                  aria-pressed={on}
                  onClick={() => apply(toggleAccount(filter, a.id))}
                >
                  <span className="fin-account-name">
                    <b>{a.name}</b>
                    <span>
                      {ACCOUNT_KIND_LABELS[a.kind as AccountKind] ?? a.kind}
                      {a.institution ? ` · ${a.institution}` : ""}
                      {isLiability(a.kind) ? " · owed" : ""}
                      {/* A closed account keeps its history but is out of the
                          net-worth total, so the rows visibly do not sum to
                          the headline. Say which one and why. */}
                      {closed ? " · closed" : ""}
                    </span>
                  </span>
                  <span
                    className="fin-account-amount"
                    data-unmeasured={measured ? undefined : "true"}
                    title={measured ? undefined : "No balance has been recorded for this account"}
                  >
                    {measured ? formatMoney(cents, { currency }) : "not measured"}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* ── The chart ── */}
        <section className="fin-card" aria-labelledby="fin-spend-h">
          <h2 id="fin-spend-h">Spend by category</h2>
          {chartRows.length === 0 ? (
            <p className="fin-empty">No settled spending in this view.</p>
          ) : (
            <ul
              className="fin-bars"
              data-has-selection={filter.category ? "true" : "false"}
            >
              {chartRows.map((row) => {
                const on = filter.category === row.categoryId;
                const pct = share(row.cents, chartTotal);
                return (
                  <li key={row.categoryId}>
                    <button
                      type="button"
                      className="fin-bar"
                      aria-pressed={on}
                      // The amount is in the accessible name because the bar
                      // itself is a length, and a length is not readable by
                      // anyone using a screen reader or a greyscale print.
                      aria-label={`${row.label}, ${formatMoney(row.cents, { currency })}, ${pct}% of spending`}
                      onClick={() => apply(toggleCategory(filter, row.categoryId))}
                    >
                      <span className="fin-bar-label">{row.label}</span>
                      <span className="fin-bar-track">
                        <span
                          className="fin-bar-fill"
                          // Inline width on the fill itself. Not a custom
                          // property on an ancestor — that inherits to every
                          // descendant — and never animated.
                          style={{ width: `${maxBar ? (row.cents / maxBar) * 100 : 0}%` }}
                        />
                      </span>
                      <span className="fin-bar-amount">
                        {formatMoney(row.cents, { currency, whole: true })}
                        <span className="fin-bar-share">{pct}%</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* ── Transactions ── */}
        <section className="fin-card" aria-labelledby="fin-tx-h">
          <h2 id="fin-tx-h">Transactions</h2>

          <div className="fin-filters">
            {filter.category && (
              <button
                type="button"
                className="fin-chip"
                onClick={() => apply(toggleCategory(filter, filter.category as string))}
              >
                {categoryLabel(filter.category)}
                <IconX />
                <span className="sr-only">Clear category filter</span>
              </button>
            )}
            {filter.accountId && (
              <button
                type="button"
                className="fin-chip"
                onClick={() => apply(toggleAccount(filter, filter.accountId as number))}
              >
                {accountById.get(filter.accountId)?.name ?? `Account ${filter.accountId}`}
                <IconX />
                <span className="sr-only">Clear account filter</span>
              </button>
            )}
            <span className="fin-filter-note">
              {filtered
                ? `${listRows.length} of ${transactions.length} shown`
                : `${transactions.length} transactions`}
            </span>
          </div>

          {listRows.length === 0 ? (
            <p className="fin-empty">
              Nothing matches this filter. Clear it above to see everything again.
            </p>
          ) : (
            <table className="fin-table">
              <caption className="sr-only">
                Transactions, newest first, grouped by date
              </caption>
              <thead>
                <tr>
                  <th scope="col">Description</th>
                  <th scope="col" className="fin-col-category">
                    Category
                  </th>
                  <th scope="col" className="fin-col-account">
                    Account
                  </th>
                  <th scope="col" className="fin-amount">
                    Amount
                  </th>
                  <th scope="col">
                    <span className="sr-only">Reviewed</span>
                  </th>
                </tr>
              </thead>
              {groups.map((group) => (
                <tbody key={group.date}>
                  <tr className="fin-day-row">
                    <th scope="colgroup" colSpan={5}>
                      {formatDay(group.date, { year: true })}
                    </th>
                  </tr>
                  {group.rows.map((row) => {
                    const state = rowState(row, reviews);
                    const isReviewed = effectiveReviewed(row, reviews);
                    const incoming = row.amountCents > 0;
                    return (
                      <tr
                        key={row.id}
                        className="fin-row"
                        // The row never changes position for either of these.
                        data-pending={state === "pending" ? "true" : undefined}
                        data-failed={state === "failed" ? "true" : undefined}
                      >
                        <td className="fin-desc">
                          <b>{row.description}</b>
                          <span>
                            {/* The merchant is a second line only when it
                                SAYS something the description does not.
                                Importers routinely set both to the same
                                string, and "Pike & Rye / Pike & Rye" is a
                                row that costs a line of height to repeat
                                itself. */}
                            {row.merchant && row.merchant !== row.description
                              ? row.merchant
                              : categoryLabel(row.category)}
                            {row.pending && (
                              <span className="fin-pending-tag">pending</span>
                            )}
                          </span>
                        </td>
                        <td className="fin-col-category">
                          {categoryLabel(row.category)}
                        </td>
                        <td className="fin-col-account">
                          {accountById.get(row.accountId)?.name ?? "—"}
                        </td>
                        <td
                          className={
                            incoming ? "fin-amount fin-amount--in" : "fin-amount"
                          }
                        >
                          {formatMoney(row.amountCents, { currency, signed: true })}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="fin-review"
                            aria-pressed={isReviewed}
                            aria-label={`Mark ${row.description} reviewed`}
                            onClick={() => void sendReview(row, nextValueFor(row, reviews))}
                          >
                            {isReviewed ? <IconCheck /> : <span aria-hidden>·</span>}
                          </button>
                          {state === "failed" && (
                            <>
                              {/*
                                A failed write needs a way out, and inferring
                                one from a checkbox that already shows the
                                wrong thing is not it. Retry re-sends what
                                failed; Dismiss drops the local override and
                                falls back to what the server actually holds.
                                Without these, `dismissReview` had no call
                                site at all and the only recovery was a
                                refresh.
                              */}
                              <span className="fin-recover">
                                <button
                                  type="button"
                                  className="fin-recover-btn"
                                  onClick={() => {
                                    const v = retryValueFor(row, reviews);
                                    if (v !== null) void sendReview(row, v);
                                  }}
                                >
                                  Retry
                                </button>
                                <button
                                  type="button"
                                  className="fin-recover-btn"
                                  onClick={() =>
                                    setReviews((m) => dismissReview(m, row.id))
                                  }
                                >
                                  Dismiss
                                </button>
                              </span>
                              <span className="sr-only" role="status">
                                Could not save. Still showing your change.
                              </span>
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              ))}
            </table>
          )}
        </section>

        {/* ── Investing: the roll-up above the position list (s11) ── */}
        {positions.length > 0 && (
          <section className="fin-card" aria-labelledby="fin-investing-h">
            <h2 id="fin-investing-h">Investing</h2>
            <div className="fin-counts">
              <div className="fin-count">
                <dt>Market value</dt>
                <dd>{formatMoney(investing.marketValueCents, { currency })}</dd>
              </div>
              <div className="fin-count">
                <dt>Cost basis</dt>
                <dd>{formatMoney(investing.costBasisCents, { currency })}</dd>
              </div>
              <div className="fin-count">
                <dt>Unrealised gain</dt>
                <dd
                  className="fin-gain"
                  data-sign={investing.gainCents < 0 ? "down" : "up"}
                >
                  {formatMoney(investing.gainCents, { currency, signed: true })}
                  {investing.costBasisCents > 0 && (
                    <span> ({investing.gainPct > 0 ? "+" : ""}{investing.gainPct}%)</span>
                  )}
                </dd>
              </div>
              <div className="fin-count">
                <dt>Positions</dt>
                <dd>{investing.count}</dd>
              </div>
            </div>
            {/* The as-of date is not decoration. These are daily snapshots,
                so a stale import must be visible rather than looking live. */}
            {investing.asOf && (
              <p className="fin-filter-note">
                Positions as of {formatDay(investing.asOf, { year: true })}.
                Updated each weekday morning from Brokerage.
              </p>
            )}
          </section>
        )}

        {/* ── Holdings ── */}
        {positions.length > 0 && (
          <section className="fin-card" aria-labelledby="fin-holdings-h">
            <h2 id="fin-holdings-h">Holdings</h2>
            <table className="fin-table">
              <thead>
                <tr>
                  <th scope="col">Symbol</th>
                  <th scope="col" className="fin-col-account">
                    Account
                  </th>
                  <th scope="col" className="fin-amount">
                    Units
                  </th>
                  <th scope="col" className="fin-amount">
                    Value
                  </th>
                  <th scope="col" className="fin-amount">
                    Gain
                  </th>
                </tr>
              </thead>
              <tbody>
                {shownPositions.map((h) => (
                  <tr key={`${h.accountId}-${h.symbol}`} className="fin-row">
                    <td className="fin-desc">
                      <b>{h.symbol}</b>
                      <span>{h.name}</span>
                    </td>
                    <td className="fin-col-account">
                      {accountById.get(h.accountId)?.name ?? "—"}
                    </td>
                    <td className="fin-amount">{h.quantityNumber}</td>
                    <td className="fin-amount">
                      {formatMoney(h.marketValueCents, { currency, whole: true })}
                    </td>
                    <td
                      className="fin-gain"
                      data-sign={h.gainCents > 0 ? "up" : h.gainCents < 0 ? "down" : undefined}
                    >
                      {formatMoney(h.gainCents, { currency, whole: true, signed: true })}
                      <span className="fin-bar-share">{h.gainPct}%</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {positions.length > TOP_N && (
              <button
                type="button"
                className="fin-chip"
                onClick={() => setAllPositions((v) => !v)}
                aria-expanded={allPositions}
              >
                {allPositions
                  ? `Show top ${TOP_N}`
                  : `Show all ${positions.length} positions`}
              </button>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
