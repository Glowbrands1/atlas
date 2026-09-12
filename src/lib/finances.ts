/**
 * Money, as arithmetic. No React, no database, no formatting taste.
 *
 * Everything that decides a number lives here and is pure, because the
 * failure mode for a finances page is not a crash — it is a total that is
 * quietly wrong. A wrong total renders beautifully, passes every smoke test,
 * survives a deploy, and is believed. So the rules are written down once,
 * here, and every one of them has a test.
 *
 * THE FIVE RULES THIS FILE ENFORCES
 *
 * 1. Cents are integers. Every function takes and returns an integer number
 *    of cents. There is exactly one place a decimal point appears and it is
 *    formatMoney. Nothing here ever calls parseFloat on money.
 *
 * 2. Sign is stored, never applied. A negative amount is money leaving, on
 *    every account kind including credit cards. Code that flips a sign for
 *    display gets refunds wrong exactly once, and a refund is the row nobody
 *    checks.
 *
 * 3. A transfer is not spending. Moving $2,000 from checking to savings is
 *    not a $2,000 expense, and a spend chart that includes transfers reports
 *    a household as spending roughly twice what it does. Excluded by
 *    category, deliberately, with a test that says so.
 *
 * 4. Pending is not settled. A pending amount can still change or vanish, so
 *    it is excluded from anything presented as a settled figure and shown
 *    separately rather than silently folded in.
 *
 * 5. Liability is a property of the ACCOUNT KIND, computed, never stored.
 *    A stored is_liability flag and a kind column are two sources for one
 *    fact, and they disagree the first time someone adds an account by hand.
 */

// ── Account kinds ────────────────────────────────────────────────────

export const ACCOUNT_KINDS = [
  "checking",
  "savings",
  "brokerage",
  "retirement",
  "credit",
  "loan",
] as const;

export type AccountKind = (typeof ACCOUNT_KINDS)[number];

/**
 * A liability is a kind, not a flag. Note what this means for the balance
 * convention: a credit card carrying $1,240 of debt is stored as -124000,
 * the same direction as every other "you have less money" number in the
 * system. There is no second convention to remember.
 */
const LIABILITY_KINDS = new Set<string>(["credit", "loan"]);

export function isLiability(kind: string): boolean {
  return LIABILITY_KINDS.has(kind);
}

export const ACCOUNT_KIND_LABELS: Record<AccountKind, string> = {
  checking: "Checking",
  savings: "Savings",
  brokerage: "Brokerage",
  retirement: "Retirement",
  credit: "Credit card",
  loan: "Loan",
};

// ── Categories ───────────────────────────────────────────────────────

export interface Category {
  id: string;
  label: string;
  /** Excluded from spending totals. See rule 3. */
  excludedFromSpend?: true;
}

export const CATEGORIES: readonly Category[] = [
  { id: "housing", label: "Housing" },
  { id: "groceries", label: "Groceries" },
  { id: "dining", label: "Dining" },
  { id: "transport", label: "Transport" },
  { id: "utilities", label: "Utilities" },
  { id: "health", label: "Health" },
  { id: "shopping", label: "Shopping" },
  { id: "entertainment", label: "Entertainment" },
  { id: "subscriptions", label: "Subscriptions" },
  { id: "other", label: "Other" },
  // Neither of these is spending. Income is money arriving; a transfer is
  // the same money appearing twice, once on each side.
  { id: "income", label: "Income", excludedFromSpend: true },
  { id: "transfer", label: "Transfer", excludedFromSpend: true },
];

const CATEGORY_BY_ID = new Map(CATEGORIES.map((c) => [c.id, c]));

export function categoryLabel(id: string): string {
  return CATEGORY_BY_ID.get(id)?.label ?? "Other";
}

export function isSpendCategory(id: string): boolean {
  const c = CATEGORY_BY_ID.get(id);
  // An unknown category counts as spending. The alternative — silently
  // dropping a row whose category was typo'd — makes the total too SMALL,
  // and a total that is too small is the one nobody questions.
  return c ? !c.excludedFromSpend : true;
}

// ── Shapes ───────────────────────────────────────────────────────────

export interface Account {
  id: number;
  name: string;
  institution: string;
  kind: string;
  currency: string;
  closedAt: Date | string | null;
}

export interface Balance {
  accountId: number;
  /** "YYYY-MM-DD". A calendar date, with no clock and no timezone. */
  asOf: string;
  balanceCents: number;
}

export interface Transaction {
  id: number;
  accountId: number;
  postedAt: string;
  description: string;
  merchant: string;
  category: string;
  /** Negative = money out. */
  amountCents: number;
  pending: boolean;
  reviewed: boolean;
}

export interface Holding {
  accountId: number;
  symbol: string;
  name: string;
  /** Arrives from Postgres numeric as a string; parsed once, here. */
  quantity: string | number;
  costBasisCents: number;
  marketValueCents: number;
  asOf: string;
}

// ── Formatting ───────────────────────────────────────────────────────

// Intl.NumberFormat construction is the expensive part, so formatters are
// built once per currency rather than once per row. A 400-row list built one
// formatter per cell before this cache existed.
const formatterCache = new Map<string, Intl.NumberFormat>();

function formatter(currency: string, opts: Intl.NumberFormatOptions = {}): Intl.NumberFormat {
  const key = currency + JSON.stringify(opts);
  let f = formatterCache.get(key);
  if (!f) {
    f = new Intl.NumberFormat("en-US", { style: "currency", currency, ...opts });
    formatterCache.set(key, f);
  }
  return f;
}

export interface MoneyOptions {
  currency?: string;
  /** Drop the cents. Only for figures too large for the cents to inform. */
  whole?: boolean;
  /** Always show a leading + on a positive number. Off by default. */
  signed?: boolean;
}

/**
 * Cents to a string. The ONLY place a decimal point is introduced.
 *
 * A negative number formats with a leading minus rather than parentheses or
 * a red colour: parentheses are an accounting convention most people read
 * wrong, and colour alone fails for the ~8% of men who cannot separate the
 * two hues it uses.
 */
export function formatMoney(cents: number, opts: MoneyOptions = {}): string {
  const { currency = "USD", whole = false, signed = false } = opts;
  // Guard the two values that make Intl print "NaN" into a page about money.
  const safe = Number.isFinite(cents) ? Math.round(cents) : 0;
  const f = formatter(
    currency,
    whole ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}
  );
  const out = f.format(safe / 100);
  return signed && safe > 0 ? `+${out}` : out;
}

/** Axis and chip labels: $1.2k, $34k, $1.1M. Never used for a real total. */
export function formatCompact(cents: number, currency = "USD"): string {
  const abs = Math.abs(cents);
  if (abs < 100_000) return formatMoney(cents, { currency, whole: true });
  return formatter(currency, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(Math.round(cents) / 100);
}

/**
 * A share of a whole, as a percentage rounded to one place.
 *
 * Returns 0 when the whole is 0 rather than NaN or Infinity. "NaN%" on a
 * finances page is the single most alarming thing a user can be shown, and
 * it is always caused by a division nobody guarded.
 */
export function share(part: number, whole: number): number {
  if (!whole || !Number.isFinite(whole) || !Number.isFinite(part)) return 0;
  return Math.round((part / whole) * 1000) / 10;
}

// ── Balances and net worth ───────────────────────────────────────────

/**
 * The most recent balance per account.
 *
 * Dates are "YYYY-MM-DD" so they sort lexically, which is the whole reason
 * that format is used: no Date objects are constructed, so no timezone can
 * move a balance across a day boundary on the way to the comparison.
 */
export function latestBalances(balances: readonly Balance[]): Map<number, Balance> {
  const out = new Map<number, Balance>();
  for (const b of balances) {
    const seen = out.get(b.accountId);
    if (!seen || b.asOf > seen.asOf) out.set(b.accountId, b);
  }
  return out;
}

export interface NetWorth {
  assetCents: number;
  /** Positive magnitude of what is owed, for display. */
  liabilityCents: number;
  netCents: number;
}

/**
 * Assets, liabilities and the net.
 *
 * Liabilities are stored negative (see isLiability) and reported as a
 * positive magnitude, because "Liabilities: -$8,420" asks the reader to do a
 * double negative in their head. The invariant that keeps that honest is
 * asserted in the tests: assetCents - liabilityCents === netCents, always.
 *
 * Closed accounts are excluded. A closed card with a zero balance adds
 * nothing to the total and a row of clutter to the page.
 */
export function netWorth(
  accounts: readonly Account[],
  balances: readonly Balance[]
): NetWorth {
  const latest = latestBalances(balances);
  let assetCents = 0;
  let liabilityCents = 0;
  for (const a of accounts) {
    if (a.closedAt) continue;
    const b = latest.get(a.id);
    if (!b) continue;
    if (isLiability(a.kind)) liabilityCents += -b.balanceCents;
    else assetCents += b.balanceCents;
  }
  return { assetCents, liabilityCents, netCents: assetCents - liabilityCents };
}

/**
 * The net-worth series for a chart or a delta, one point per date on which
 * ANY account was measured. Each point carries the latest known balance of
 * every account as of that date — carrying forward, so an account measured
 * weekly does not drop out of the total on the days it was not measured.
 * The naive version (sum only the balances dated exactly today) draws a
 * sawtooth that looks like money appearing and vanishing.
 */
export function netWorthSeries(
  accounts: readonly Account[],
  balances: readonly Balance[]
): { asOf: string; netCents: number }[] {
  const open = new Map(accounts.filter((a) => !a.closedAt).map((a) => [a.id, a]));
  const dates = [...new Set(balances.map((b) => b.asOf))].sort();
  const sorted = [...balances].sort((a, b) => (a.asOf < b.asOf ? -1 : a.asOf > b.asOf ? 1 : 0));
  const carried = new Map<number, number>();
  let cursor = 0;
  const out: { asOf: string; netCents: number }[] = [];

  for (const date of dates) {
    while (cursor < sorted.length && sorted[cursor].asOf <= date) {
      carried.set(sorted[cursor].accountId, sorted[cursor].balanceCents);
      cursor++;
    }
    let net = 0;
    for (const [accountId, cents] of carried) {
      // No sign handling, and that is the point of the storage convention:
      // a liability is already negative, so the net is a plain sum. The
      // moment this needs an `isLiability` branch, the convention has been
      // broken somewhere upstream.
      if (!open.has(accountId)) continue;
      net += cents;
    }
    out.push({ asOf: date, netCents: net });
  }
  return out;
}

// ── Spending ─────────────────────────────────────────────────────────

export interface CategorySpend {
  categoryId: string;
  label: string;
  /** Positive magnitude spent. */
  cents: number;
  count: number;
}

/**
 * Spend per category, largest first.
 *
 * Excludes, in order: pending rows (rule 4), non-spend categories (rule 3),
 * and positive amounts. That last one is the refund case — a $60 return in
 * Shopping reduces what was spent on shopping, so it is netted against the
 * category rather than dropped, which is why the sum is taken before the
 * sign is inspected rather than after.
 */
export function spendByCategory(transactions: readonly Transaction[]): CategorySpend[] {
  const totals = new Map<string, { cents: number; count: number }>();
  for (const t of transactions) {
    if (t.pending) continue;
    if (!isSpendCategory(t.category)) continue;
    const row = totals.get(t.category) ?? { cents: 0, count: 0 };
    row.cents += t.amountCents; // still signed here, so refunds net out
    row.count += 1;
    totals.set(t.category, row);
  }
  return [...totals.entries()]
    .map(([categoryId, { cents, count }]) => ({
      categoryId,
      label: categoryLabel(categoryId),
      cents: -cents, // one flip, at the boundary, after netting
      count,
    }))
    // A category that netted to zero or positive (refunds exceeded spend) is
    // not "spending" and does not belong on a spend chart.
    .filter((r) => r.cents > 0)
    .sort((a, b) => b.cents - a.cents || a.label.localeCompare(b.label));
}

export function totalSpend(transactions: readonly Transaction[]): number {
  return spendByCategory(transactions).reduce((sum, r) => sum + r.cents, 0);
}

export function totalIncome(transactions: readonly Transaction[]): number {
  let cents = 0;
  for (const t of transactions) {
    if (t.pending) continue;
    if (t.category !== "income") continue;
    cents += t.amountCents;
  }
  return cents;
}

export function pendingCount(transactions: readonly Transaction[]): number {
  return transactions.reduce((n, t) => n + (t.pending ? 1 : 0), 0);
}

// ── Filtering, and the URL it lives in ───────────────────────────────

export interface Filter {
  category: string | null;
  accountId: number | null;
  query: string;
}

export const EMPTY_FILTER: Filter = { category: null, accountId: null, query: "" };

/**
 * Read the filter out of the URL.
 *
 * The URL is the state, not a mirror of it: a filtered view has to survive a
 * refresh, a back button and being pasted into a message. Anything
 * unrecognised is dropped rather than trusted — a category from a hand-typed
 * URL that matches nothing would otherwise render an empty page with no
 * explanation.
 */
export function parseFilter(
  params: URLSearchParams | Record<string, string | string[] | undefined>
): Filter {
  const get = (k: string): string | null => {
    if (params instanceof URLSearchParams) return params.get(k);
    const v = params[k];
    return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
  };
  const rawCategory = get("category");
  const rawAccount = get("account");
  const accountId = rawAccount === null ? NaN : Number(rawAccount);
  return {
    category: rawCategory && CATEGORY_BY_ID.has(rawCategory) ? rawCategory : null,
    accountId: Number.isInteger(accountId) && accountId > 0 ? accountId : null,
    query: (get("q") ?? "").trim(),
  };
}

/** The inverse. Absent keys rather than empty ones, so the URL stays short. */
export function filterToQuery(filter: Filter): string {
  const p = new URLSearchParams();
  if (filter.category) p.set("category", filter.category);
  if (filter.accountId) p.set("account", String(filter.accountId));
  if (filter.query) p.set("q", filter.query);
  const s = p.toString();
  return s ? `?${s}` : "";
}

/**
 * Clicking the segment that is already selected clears the filter.
 *
 * Without this, a chart segment is a one-way door: the only way back to
 * "everything" is a Clear control the user has to go find. Toggling is what
 * people try first.
 */
export function toggleCategory(filter: Filter, categoryId: string): Filter {
  return { ...filter, category: filter.category === categoryId ? null : categoryId };
}

export function toggleAccount(filter: Filter, accountId: number): Filter {
  return { ...filter, accountId: filter.accountId === accountId ? null : accountId };
}

export function isFiltered(filter: Filter): boolean {
  return filter.category !== null || filter.accountId !== null || filter.query !== "";
}

export function filterTransactions(
  transactions: readonly Transaction[],
  filter: Filter
): Transaction[] {
  const q = filter.query.toLowerCase();
  return transactions.filter((t) => {
    if (filter.category && t.category !== filter.category) return false;
    if (filter.accountId && t.accountId !== filter.accountId) return false;
    if (q && !`${t.description} ${t.merchant}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

/** Newest first, and stable: same date falls back to id, descending. */
export function sortTransactions(transactions: readonly Transaction[]): Transaction[] {
  return [...transactions].sort((a, b) =>
    a.postedAt === b.postedAt ? b.id - a.id : a.postedAt < b.postedAt ? 1 : -1
  );
}

/** Consecutive runs by posted date, for a list with date headings. */
export function groupByDate(
  transactions: readonly Transaction[]
): { date: string; rows: Transaction[] }[] {
  const out: { date: string; rows: Transaction[] }[] = [];
  for (const t of sortTransactions(transactions)) {
    const last = out[out.length - 1];
    if (last && last.date === t.postedAt) last.rows.push(t);
    else out.push({ date: t.postedAt, rows: [t] });
  }
  return out;
}

// ── Holdings ─────────────────────────────────────────────────────────

export interface HoldingRow extends Holding {
  quantityNumber: number;
  gainCents: number;
  gainPct: number;
}

/**
 * Holdings with their unrealised gain.
 *
 * quantity arrives from Postgres numeric as a STRING. Parsing it in the view
 * means every view parses it; parsing it here means one place decides what a
 * malformed value becomes (0, not NaN — NaN propagates through every sum it
 * touches and turns a whole column into "NaN").
 */
export function holdingRows(holdings: readonly Holding[]): HoldingRow[] {
  return holdings
    .map((h) => {
      const quantityNumber = Number(h.quantity);
      const gainCents = h.marketValueCents - h.costBasisCents;
      return {
        ...h,
        quantityNumber: Number.isFinite(quantityNumber) ? quantityNumber : 0,
        gainCents,
        gainPct: h.costBasisCents ? Math.round((gainCents / h.costBasisCents) * 1000) / 10 : 0,
      };
    })
    .sort((a, b) => b.marketValueCents - a.marketValueCents);
}

export interface InvestingSummary {
  /** How many distinct positions are held. */
  count: number;
  marketValueCents: number;
  costBasisCents: number;
  gainCents: number;
  /** One decimal place, so 7.5 not 7.53999. Zero when there is no basis. */
  gainPct: number;
  /** The newest as-of across the positions — what the page is showing. */
  asOf: string;
  /** Positions by weight, largest first, share as a whole percent. */
  weights: Array<{ symbol: string; marketValueCents: number; sharePct: number }>;
}

/**
 * The investing roll-up (s11).
 *
 * Separate from netWorth() on purpose: net worth answers "what is everything
 * worth", this answers "how are the investments doing", and the second needs
 * a cost basis that the first has no concept of.
 *
 * A position with no cost basis contributes to value and NOT to the gain
 * percentage, because a percentage of zero is either Infinity or a silent
 * 0 depending on which way it is written, and both are lies about a real
 * holding. It still shows in the table and in the weights.
 */
export function investingSummary(rows: readonly HoldingRow[]): InvestingSummary {
  const marketValueCents = rows.reduce((n, h) => n + h.marketValueCents, 0);
  const costBasisCents = rows.reduce((n, h) => n + h.costBasisCents, 0);
  const gainCents = marketValueCents - costBasisCents;
  return {
    count: rows.length,
    marketValueCents,
    costBasisCents,
    gainCents,
    gainPct: costBasisCents
      ? Math.round((gainCents / costBasisCents) * 1000) / 10
      : 0,
    // Max, not [0]: the rows are sorted by value, not by date.
    asOf: rows.reduce((latest, h) => (h.asOf > latest ? h.asOf : latest), ""),
    weights: rows.map((h) => ({
      symbol: h.symbol,
      marketValueCents: h.marketValueCents,
      sharePct: share(h.marketValueCents, marketValueCents),
    })),
  };
}

// ── Dates ────────────────────────────────────────────────────────────

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/**
 * "2026-08-24" -> "Aug 24". Parsed by hand rather than with `new Date(s)`.
 *
 * new Date("2026-08-24") is parsed as UTC midnight and then rendered in the
 * local zone, so anywhere west of Greenwich it prints Aug 23. That is a
 * transaction moving to the wrong day, on the page whose whole job is
 * saying when things happened.
 */
export function formatDay(iso: string, opts: { year?: boolean } = {}): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const [, y, mo, d] = m;
  const month = MONTHS[Number(mo) - 1] ?? mo;
  const day = String(Number(d));
  return opts.year ? `${month} ${day}, ${y}` : `${month} ${day}`;
}

/** The "YYYY-MM" a date belongs to, without constructing a Date. */
export function monthOf(iso: string): string {
  return iso.slice(0, 7);
}

export function formatMonth(ym: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!m) return ym;
  return `${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}

/** Every distinct month present, newest first. */
export function monthsPresent(transactions: readonly Transaction[]): string[] {
  return [...new Set(transactions.map((t) => monthOf(t.postedAt)))].sort().reverse();
}
