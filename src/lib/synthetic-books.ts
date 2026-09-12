/**
 * Synthetic finances: six months of accounts, balances, transactions and
 * holdings ending 2026-08-24, shaped to exercise every edge case
 * lib/finances.ts has a rule for — refunds, pending rows, a closed account,
 * a losing holding.
 *
 * THIS IS SYNTHETIC DATA. Every institution, merchant and fund below is
 * invented. There is no real account number, routing number, credential or
 * real person's name anywhere in this file, and the schema has no column to
 * put one in even by accident.
 *
 * PURE, AND IN lib/ RATHER THAN db/ FOR A REASON. It was written next to the
 * seed script, which meant importing the generator also imported the drizzle
 * client and constructed a Postgres pool — so a test of a pure function
 * could not run without a database in the room. Nothing here does I/O,
 * reads the clock, or calls Math.random: a seeded PRNG means the properties
 * the test suite checks ("exactly five pending rows", "at least one losing
 * holding") are facts about the generator rather than luck on the day.
 *
 * The db-writing half is src/db/seed-finances.ts.
 */

import type { AccountKind } from "./finances";


// ── Deterministic PRNG ───────────────────────────────────────────────
//
// mulberry32: small, dependency-free, and good enough for synthetic data.
// Same seed in, same stream of floats out, forever — which is the whole
// point. Math.random() would make every property the test suite checks
// ("is there at least one loss", "are there exactly 5 pending rows")
// true only by luck.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rng = () => number;

function randFloat(rng: Rng, min: number, max: number): number {
  return rng() * (max - min) + min;
}
function randInt(rng: Rng, min: number, max: number): number {
  return Math.floor(rng() * (max - min + 1)) + min;
}
function pick<T>(rng: Rng, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)];
}
function chance(rng: Rng, p: number): boolean {
  return rng() < p;
}

/** Dollars to cents, rounded here — the only place a decimal enters this file. */
function dollars(n: number): number {
  return Math.round(n * 100);
}

// ── Dates, by hand ───────────────────────────────────────────────────
//
// No `new Date(dateString)` anywhere below. That constructor parses as UTC
// midnight and a local-zone render can push it a day into the past — a real
// bug this codebase has already paid for once. addDays does its arithmetic
// entirely in UTC (Date.UTC in, getUTC* out) so there is no local zone in
// the loop to disagree with, and ymdStr never touches a Date at all.
type Ymd = readonly [number, number, number];

function addDays([y, m, d]: Ymd, delta: number): Ymd {
  const t = Date.UTC(y, m - 1, d) + delta * 86_400_000;
  const dt = new Date(t);
  return [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()];
}
function ymdStr([y, m, d]: Ymd): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const END: Ymd = [2026, 8, 24];
const WEEKS = 26;
// START is pinned to a whole number of weeks before END so the last weekly
// balance point lands exactly on END, not up to six days short of it.
const START: Ymd = addDays(END, -(WEEKS - 1) * 7);
const DAYS = (WEEKS - 1) * 7 + 1; // inclusive day count from START to END, 176

// ── Shapes ───────────────────────────────────────────────────────────
//
// None of these carry a database id. accountKey is the join column between
// the four arrays until main() inserts the accounts and learns their real
// ids — a pure function has no id to hand out.

export interface SyntheticAccount {
  key: string;
  name: string;
  institution: string;
  kind: AccountKind;
  /** "YYYY-MM-DD" or null. Never a Date. */
  closedAt: string | null;
}

export interface SyntheticBalance {
  accountKey: string;
  asOf: string;
  balanceCents: number;
}

export interface SyntheticTransaction {
  accountKey: string;
  postedAt: string;
  description: string;
  merchant: string;
  category: string;
  amountCents: number;
  pending: boolean;
  reviewed: boolean;
}

export interface SyntheticHolding {
  accountKey: string;
  symbol: string;
  name: string;
  /** String, matching how numeric arrives from and goes back to Postgres. */
  quantity: string;
  costBasisCents: number;
  marketValueCents: number;
  asOf: string;
}

export interface SyntheticBooks {
  accounts: SyntheticAccount[];
  balances: SyntheticBalance[];
  transactions: SyntheticTransaction[];
  holdings: SyntheticHolding[];
}

const SEED = 20260824;

// ── Accounts ─────────────────────────────────────────────────────────
//
// Compile-time coverage check: if ACCOUNT_KINDS ever grows, this object
// stops compiling until the new kind gets a synthetic account too, instead
// of silently shipping seed data that only covers five of six.
const _kindsCovered: Record<AccountKind, true> = {
  checking: true,
  savings: true,
  brokerage: true,
  retirement: true,
  credit: true,
  loan: true,
};
void _kindsCovered;

// ── Merchant pools ───────────────────────────────────────────────────

const MERCHANTS = {
  groceries: ["Harvest Grocer", "Northgate Market", "Cornerstone Foods"],
  dining: ["Blue Spoon Cafe", "Pike & Rye", "Golden Wok", "Corner Bagel", "Maple Diner"],
  transport: ["Metro Transit", "QuickFuel Station", "CityPark Garage", "Rideline"],
  health: ["Willow Health Clinic", "Corner Pharmacy", "Bright Smile Dental"],
  shopping: ["Foundry Goods", "Northgate Mall", "Greenline Outfitters"],
  entertainment: ["Riverside Cinema", "Level Up Arcade", "The Sound Room"],
  other: ["General Store", "Corner Kiosk"],
} as const;

const SUBSCRIPTIONS = [
  { desc: "Streamflix", merchant: "Streamflix", amount: dollars(15.99) },
  { desc: "ClarityFit Gym", merchant: "ClarityFit", amount: dollars(42.0) },
  { desc: "CloudDrive Storage", merchant: "CloudDrive", amount: dollars(9.99) },
  { desc: "DailyNews+", merchant: "DailyNews+", amount: dollars(6.5) },
];

function mkTx(
  accountKey: string,
  date: Ymd,
  description: string,
  merchant: string,
  category: string,
  amountCents: number,
  pending: boolean,
  reviewed: boolean
): SyntheticTransaction {
  return {
    accountKey,
    postedAt: ymdStr(date),
    description,
    merchant,
    category,
    amountCents: Math.round(amountCents),
    pending,
    reviewed,
  };
}

// ── Balances ─────────────────────────────────────────────────────────
//
// One point per week, oldest to newest, ending on END — except the loan,
// which stops early on purpose (see genLoanBalances).

function weeklyDates(): Ymd[] {
  return Array.from({ length: WEEKS }, (_, w) => addDays(START, w * 7));
}

function genCheckingBalances(rng: Rng): SyntheticBalance[] {
  let bal = dollars(3100);
  return weeklyDates().map((date, w) => {
    if (w % 2 === 0) bal += dollars(randFloat(rng, 2350, 2550)); // payday
    bal -= dollars(randFloat(rng, 550, 950)); // the week's spend
    bal += dollars(randFloat(rng, -80, 80)); // noise
    if (bal < dollars(400)) bal = dollars(400) + Math.round(rng() * dollars(200));
    return { accountKey: "checking", asOf: ymdStr(date), balanceCents: bal };
  });
}

function genSavingsBalances(rng: Rng): SyntheticBalance[] {
  let bal = dollars(7800);
  return weeklyDates().map((date) => {
    bal += dollars(randFloat(rng, 110, 320)); // steady contribution + interest drift
    if (chance(rng, 0.15)) bal += dollars(randFloat(rng, 200, 600)); // an extra deposit some weeks
    return { accountKey: "savings", asOf: ymdStr(date), balanceCents: bal };
  });
}

/** Shared shape for brokerage and retirement: a drifting random walk. */
function genMarketBalances(
  rng: Rng,
  key: string,
  startCents: number,
  driftPerWeek: number,
  volatility: number
): SyntheticBalance[] {
  let bal = startCents;
  return weeklyDates().map((date) => {
    const drift = bal * driftPerWeek;
    const noise = bal * randFloat(rng, -volatility, volatility);
    bal = Math.round(bal + drift + noise);
    return { accountKey: key, asOf: ymdStr(date), balanceCents: bal };
  });
}

function genCreditBalances(rng: Rng): SyntheticBalance[] {
  let bal = -dollars(900);
  return weeklyDates().map((date, w) => {
    bal -= dollars(randFloat(rng, 90, 260)); // the week's purchases
    if (w % 4 === 3) bal += dollars(randFloat(rng, 700, 1150)); // roughly monthly payment
    if (bal > 0) bal = -dollars(randFloat(rng, 20, 120)); // a payment overshoots into credit; pull back to owing a little
    return { accountKey: "credit", asOf: ymdStr(date), balanceCents: bal };
  });
}

/** Amortises to zero and then the account closes — the closed-account fixture. */
function genLoanBalances(rng: Rng): { balances: SyntheticBalance[]; closedAt: string } {
  const out: SyntheticBalance[] = [];
  let bal = -dollars(16_800);
  let closedAt: string | null = null;
  for (const date of weeklyDates()) {
    if (closedAt) break;
    bal += dollars(750) + Math.round(randFloat(rng, -30, 30) * 100);
    if (bal >= 0) {
      bal = 0;
      closedAt = ymdStr(date);
    }
    out.push({ accountKey: "loan", asOf: ymdStr(date), balanceCents: bal });
  }
  // Should always amortise inside the window at the payment schedule above,
  // but if a future tweak to the rng or the payment size stops it from
  // reaching zero, force a close at the last point rather than silently
  // shipping an open "loan" account and losing the closed-account fixture.
  if (!closedAt) closedAt = out[out.length - 1]!.asOf;
  return { balances: out, closedAt };
}

// ── Holdings ─────────────────────────────────────────────────────────
//
// Invented funds, not real tickers — see the file header. Factors are
// fixed, not randomised, because the whole reason this fixture exists is
// "at least one loss": leaving that to chance would make the test that
// depends on it flaky exactly like the header comment warns against.
interface HoldingSeed {
  accountKey: string;
  symbol: string;
  name: string;
  quantity: number;
  costPerShare: number;
  gainFactor: number; // marketValue = costBasis * (1 + gainFactor)
}

const HOLDING_SEEDS: HoldingSeed[] = [
  { accountKey: "brokerage", symbol: "BMKT", name: "Broad Market Index Fund", quantity: 84.25, costPerShare: 210, gainFactor: 0.14 },
  { accountKey: "brokerage", symbol: "TUSE", name: "Total US Equity ETF", quantity: 46.5, costPerShare: 165, gainFactor: 0.09 },
  { accountKey: "brokerage", symbol: "GBND", name: "Global Bond Index", quantity: 120.0, costPerShare: 48, gainFactor: -0.06 },
  { accountKey: "brokerage", symbol: "TGRO", name: "Tech Growth ETF", quantity: 18.75, costPerShare: 240, gainFactor: 0.31 },
  { accountKey: "retirement", symbol: "BMKTX", name: "Broad Market Index Fund - Retirement Class", quantity: 210.4, costPerShare: 88, gainFactor: 0.18 },
  { accountKey: "retirement", symbol: "INTLX", name: "International Index Fund", quantity: 95.0, costPerShare: 52, gainFactor: -0.03 },
  { accountKey: "retirement", symbol: "BNDX2", name: "Bond Index Fund", quantity: 160.2, costPerShare: 41, gainFactor: 0.02 },
  { accountKey: "retirement", symbol: "TGT55", name: "Target 2055 Retirement Fund", quantity: 305.6, costPerShare: 33, gainFactor: 0.11 },
];

function genHoldings(): SyntheticHolding[] {
  return HOLDING_SEEDS.map((h) => {
    const costBasisCents = dollars(h.quantity * h.costPerShare);
    const marketValueCents = Math.round(costBasisCents * (1 + h.gainFactor));
    return {
      accountKey: h.accountKey,
      symbol: h.symbol,
      name: h.name,
      quantity: h.quantity.toFixed(4),
      costBasisCents,
      marketValueCents,
      asOf: ymdStr(END),
    };
  });
}

// ── Transactions ─────────────────────────────────────────────────────

function genRecurring(rng: Rng): SyntheticTransaction[] {
  const out: SyntheticTransaction[] = [];

  // Rent, once a month, six times.
  for (let i = 0; i < 6; i++) {
    const date = addDays(START, i * 30 + randInt(rng, 0, 2));
    out.push(
      mkTx("checking", date, "Rent", "Northgate Property Mgmt", "housing", -dollars(1650 + randInt(rng, 0, 40)), false, true)
    );
  }

  // Two utility bills a month, six months.
  for (let i = 0; i < 6; i++) {
    out.push(
      mkTx(
        "checking",
        addDays(START, i * 30 + 5),
        "Electric Bill",
        "Northgate Power & Light",
        "utilities",
        -dollars(randFloat(rng, 70, 130)),
        false,
        true
      )
    );
    out.push(
      mkTx(
        "checking",
        addDays(START, i * 30 + 18),
        "Internet Bill",
        "Clearwater Utilities",
        "utilities",
        -dollars(randFloat(rng, 55, 90)),
        false,
        true
      )
    );
  }

  // Subscriptions: exactly the same amount every month, six months each.
  for (const sub of SUBSCRIPTIONS) {
    const dayOffset = randInt(rng, 3, 26);
    const accountKey = chance(rng, 0.5) ? "checking" : "credit";
    for (let i = 0; i < 6; i++) {
      out.push(
        mkTx(accountKey, addDays(START, i * 30 + dayOffset), sub.desc, sub.merchant, "subscriptions", -sub.amount, false, true)
      );
    }
  }

  // Two paychecks a month, six months.
  for (let i = 0; i < 6; i++) {
    out.push(
      mkTx("checking", addDays(START, i * 30 + 1), "Payroll Deposit", "Employer Payroll", "income", dollars(randFloat(rng, 2400, 2550)), false, true)
    );
    out.push(
      mkTx("checking", addDays(START, i * 30 + 15), "Payroll Deposit", "Employer Payroll", "income", dollars(randFloat(rng, 2400, 2550)), false, true)
    );
  }

  // Transfers to savings, spread across the window, both sides of the ledger.
  for (let i = 0; i < 14; i++) {
    const date = addDays(START, Math.floor((DAYS / 14) * i) + randInt(rng, 0, 5));
    const amt = dollars(randFloat(rng, 300, 850));
    out.push(mkTx("checking", date, "Transfer to Savings", "", "transfer", -amt, false, true));
    out.push(mkTx("savings", date, "Transfer from Checking", "", "transfer", amt, false, true));
  }

  // Credit card payments, monthly, both sides. Positive on the credit
  // account even though it's a liability — sign is about the row, not the
  // account kind (see lib/finances.ts rule 2).
  for (let i = 0; i < 6; i++) {
    const date = addDays(START, i * 30 + 20);
    const amt = dollars(randFloat(rng, 500, 1150));
    out.push(mkTx("checking", date, "Credit Card Payment", "Northgate Bank", "transfer", -amt, false, true));
    out.push(mkTx("credit", date, "Payment Received", "Northgate Bank", "transfer", amt, false, true));
  }

  return out;
}

function genDailySpend(rng: Rng): SyntheticTransaction[] {
  const out: SyntheticTransaction[] = [];
  for (let d = 0; d < DAYS; d++) {
    const date = addDays(START, d);

    if (chance(rng, 0.25)) {
      // groceries, 1-2x/week
      out.push(
        mkTx(chance(rng, 0.7) ? "checking" : "credit", date, pick(rng, MERCHANTS.groceries), pick(rng, MERCHANTS.groceries), "groceries", -dollars(randFloat(rng, 22, 140)), false, chance(rng, 0.85))
      );
    }
    if (chance(rng, 0.85)) {
      // dining, frequent and small
      const merchant = pick(rng, MERCHANTS.dining);
      out.push(mkTx("credit", date, merchant, merchant, "dining", -dollars(randFloat(rng, 6, 42)), false, chance(rng, 0.85)));
    }
    if (chance(rng, 0.38)) {
      const merchant = pick(rng, MERCHANTS.transport);
      out.push(mkTx(chance(rng, 0.5) ? "checking" : "credit", date, merchant, merchant, "transport", -dollars(randFloat(rng, 15, 75)), false, chance(rng, 0.85)));
    }
    if (chance(rng, 0.15)) {
      const merchant = pick(rng, MERCHANTS.shopping);
      out.push(mkTx("credit", date, merchant, merchant, "shopping", -dollars(randFloat(rng, 18, 210)), false, chance(rng, 0.85)));
    }
    if (chance(rng, 0.13)) {
      const merchant = pick(rng, MERCHANTS.entertainment);
      out.push(mkTx("credit", date, merchant, merchant, "entertainment", -dollars(randFloat(rng, 10, 85)), false, chance(rng, 0.85)));
    }
    if (chance(rng, 0.07)) {
      const merchant = pick(rng, MERCHANTS.health);
      out.push(mkTx(chance(rng, 0.5) ? "checking" : "credit", date, merchant, merchant, "health", -dollars(randFloat(rng, 20, 260)), false, chance(rng, 0.85)));
    }
    if (chance(rng, 0.04)) {
      const merchant = pick(rng, MERCHANTS.other);
      out.push(mkTx("credit", date, merchant, merchant, "other", -dollars(randFloat(rng, 8, 60)), false, chance(rng, 0.85)));
    }
  }
  return out;
}

/**
 * A refund is a positive amount inside a spend category — the case that
 * breaks a naive "spend = negative rows" reading. Fixed, not sampled, so
 * this fixture exists on every run rather than most of them.
 */
function genRefunds(): SyntheticTransaction[] {
  return [
    mkTx("credit", addDays(START, 40), "Refund: Returned Item", pick2("shopping"), "shopping", dollars(64.5), false, true),
    mkTx("credit", addDays(START, 95), "Refund: Order Correction", pick2("dining"), "dining", dollars(12.2), false, true),
    mkTx("checking", addDays(START, 150), "Refund: Overcharge", pick2("groceries"), "groceries", dollars(18.75), false, true),
  ];
}
function pick2(kind: "shopping" | "dining" | "groceries"): string {
  return MERCHANTS[kind][0];
}

/** Marks up to 5 transactions from the most recent week as pending. */
function applyPending(rng: Rng, transactions: SyntheticTransaction[]): void {
  const weekStart = ymdStr(addDays(END, -6));
  const candidates = transactions.filter(
    (t) => t.postedAt >= weekStart && t.category !== "income" && t.category !== "transfer"
  );
  // Shuffle deterministically (Fisher-Yates) so "which 5" still depends only
  // on the seed, then mark the first 5.
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j]!, candidates[i]!];
  }
  for (const t of candidates.slice(0, 5)) {
    t.pending = true;
    t.reviewed = false;
  }
}

// ── Entry point ──────────────────────────────────────────────────────

export function generateBooks(seed: number = SEED): SyntheticBooks {
  const rng = mulberry32(seed);

  const loan = genLoanBalances(rng);

  const accounts: SyntheticAccount[] = [
    { key: "checking", name: "Northgate Checking", institution: "Northgate Bank", kind: "checking", closedAt: null },
    { key: "savings", name: "Meridian Savings", institution: "Meridian Credit Union", kind: "savings", closedAt: null },
    { key: "brokerage", name: "Fairview Brokerage", institution: "Fairview Investments", kind: "brokerage", closedAt: null },
    { key: "retirement", name: "Cascade 401(k)", institution: "Cascade Retirement Trust", kind: "retirement", closedAt: null },
    { key: "credit", name: "Northgate Rewards Card", institution: "Northgate Bank", kind: "credit", closedAt: null },
    // Paid off mid-window and closed — this is the fixture that exercises
    // the closed-account exclusion path in netWorth/netWorthSeries.
    { key: "loan", name: "Summit Auto Loan", institution: "Summit Consumer Finance", kind: "loan", closedAt: loan.closedAt },
  ];

  const balances: SyntheticBalance[] = [
    ...genCheckingBalances(rng),
    ...genSavingsBalances(rng),
    ...genMarketBalances(rng, "brokerage", dollars(41_000), 0.002, 0.025),
    ...genMarketBalances(rng, "retirement", dollars(148_000), 0.0018, 0.018),
    ...genCreditBalances(rng),
    ...loan.balances,
  ];

  const transactions: SyntheticTransaction[] = [...genRecurring(rng), ...genDailySpend(rng), ...genRefunds()];
  applyPending(rng, transactions);

  const holdingsOut = genHoldings();

  return { accounts, balances, transactions, holdings: holdingsOut };
}
