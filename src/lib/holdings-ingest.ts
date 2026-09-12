/**
 * Taking a brokerage snapshot in from outside, safely.
 *
 * s11. Owner asked for their Brokerage holdings to land on the Finances page
 * every weekday morning. The read happens on Claude's side (the Brokerage
 * connector is not reachable from Vercel), so ATLAS needs one door that
 * accepts a finished snapshot. This is the validator and the writer behind
 * that door.
 *
 * WHY THE VALIDATION IS THIS STRICT. Everything here becomes a number on a
 * money page, and a wrong number on a money page is not a visible failure —
 * it is a total that is quietly off and a chart with a step nobody can
 * explain. So:
 *
 * - Nothing is coerced. `Number(x)` turns "12abc" into NaN and NaN sums to
 *   NaN, which turns a whole column into "NaN"; `Number("")` is 0, which is
 *   worse, because 0 looks like an answer. Every field is type-checked and
 *   the payload is refused if it is not already the right shape.
 * - A single bad row rejects the WHOLE payload. A partial write leaves the
 *   page showing some of today and some of last Tuesday, with no way to see
 *   which is which. All or nothing is the only honest option.
 * - asOf is bounded. A typo'd year writes a phantom history point that the
 *   net-worth chart will happily draw a line to, and nobody would ever go
 *   looking for a row dated 2062.
 *
 * WHY IT WRITES A BALANCE TOO. Holdings alone would give a Holdings table
 * and leave net worth untouched — so the page would show the positions
 * and a net worth that does not include them. One balance row per account
 * per day (cash + market value) is what makes the brokerage account a real
 * member of the roll-up and puts it on the net-worth series.
 *
 * IDEMPOTENT BY CONSTRUCTION. Both writes upsert on the natural key that
 * already exists in the schema — (account, symbol, as_of) for a holding and
 * (account, as_of) for a balance — so running the job twice in a morning
 * overwrites the day rather than doubling it. That unique index is there
 * because a re-run of a seed once doubled every number on this page.
 */
import { db } from "@/db";
import { accountBalances, financeAccounts, holdings } from "@/db/schema";
import { sql } from "drizzle-orm";

/** Account kinds this door will accept. A brokerage snapshot is not a loan. */
const KINDS = new Set(["brokerage", "retirement"]);

const MAX_ACCOUNTS = 10;
const MAX_POSITIONS = 500;
/** A cent value larger than this is a typo, not a portfolio. */
const MAX_CENTS = 1e12;
const MAX_QUANTITY = 1e9;
/** How far back a snapshot may be dated. Older than this is a mistake. */
const MAX_AGE_DAYS = 30;

export interface IngestPosition {
  symbol: string;
  name: string;
  /** Kept as a string all the way to Postgres numeric — see below. */
  quantity: string;
  costBasisCents: number;
  marketValueCents: number;
}

export interface IngestAccount {
  name: string;
  institution: string;
  kind: string;
  currency: string;
  /** Uninvested cash, so the account balance is the whole account. */
  cashCents: number;
  positions: IngestPosition[];
}

export interface IngestPayload {
  asOf: string;
  accounts: IngestAccount[];
}

export type ParseResult =
  | { ok: true; value: IngestPayload }
  | { ok: false; error: string };

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** An integer number of cents, and actually a number. */
function centsOf(v: unknown, field: string): number | string {
  if (typeof v !== "number" || !Number.isFinite(v)) return `${field} must be a number`;
  if (!Number.isInteger(v)) return `${field} must be an integer number of cents`;
  if (Math.abs(v) > MAX_CENTS) return `${field} is implausibly large`;
  return v;
}

/**
 * Quantity stays a STRING.
 *
 * Fractional shares are real and brokerages quote eight decimal places;
 * 7.737858 through a float and back is not always 7.737858. The column is
 * numeric(20,8), so passing the string through unparsed lets Postgres do the
 * decimal arithmetic exactly. It is validated by pattern, not by parsing.
 */
function quantityOf(v: unknown): string | { error: string } {
  const raw = typeof v === "number" ? String(v) : v;
  if (typeof raw !== "string" || !/^\d{1,12}(\.\d{1,8})?$/.test(raw.trim()))
    return { error: "quantity must be a positive decimal with at most 8 places" };
  const asNumber = Number(raw);
  if (!Number.isFinite(asNumber) || asNumber <= 0)
    return { error: "quantity must be greater than zero" };
  if (asNumber > MAX_QUANTITY) return { error: "quantity is implausibly large" };
  return raw.trim();
}

function isSaneAsOf(iso: unknown): boolean {
  if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const t = Date.parse(iso + "T00:00:00Z");
  if (!Number.isFinite(t)) return false;
  const today = Date.now();
  // Tomorrow is allowed: the job runs early and a timezone can put it a day
  // ahead of the server. Anything beyond that is a typo.
  if (t > today + 2 * 86_400_000) return false;
  if (t < today - MAX_AGE_DAYS * 86_400_000) return false;
  return true;
}

/**
 * Validate an untrusted body into a payload, or say exactly what is wrong.
 * Pure: no database, no clock beyond the asOf bound, so it is fully testable.
 */
export function parseHoldingsPayload(body: unknown): ParseResult {
  if (!isPlainObject(body)) return { ok: false, error: "body must be an object" };

  if (!isSaneAsOf(body.asOf))
    return { ok: false, error: "asOf must be a YYYY-MM-DD date within the last 30 days" };
  const asOf = body.asOf as string;

  if (!Array.isArray(body.accounts) || body.accounts.length === 0)
    return { ok: false, error: "accounts must be a non-empty array" };
  if (body.accounts.length > MAX_ACCOUNTS)
    return { ok: false, error: `at most ${MAX_ACCOUNTS} accounts per snapshot` };

  const accounts: IngestAccount[] = [];
  const seenAccounts = new Set<string>();

  for (const [i, raw] of body.accounts.entries()) {
    const where = `accounts[${i}]`;
    if (!isPlainObject(raw)) return { ok: false, error: `${where} must be an object` };

    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    if (!name || name.length > 80)
      return { ok: false, error: `${where}.name must be 1-80 characters` };

    const institution =
      typeof raw.institution === "string" ? raw.institution.trim() : "";
    if (!institution || institution.length > 80)
      return { ok: false, error: `${where}.institution must be 1-80 characters` };

    // The natural key in the schema is (name, institution). Two accounts
    // colliding on it in one payload would have the second silently
    // overwrite the first.
    const key = `${name}|${institution}`.toLowerCase();
    if (seenAccounts.has(key))
      return { ok: false, error: `${where} duplicates an earlier account (${name})` };
    seenAccounts.add(key);

    const kind = typeof raw.kind === "string" ? raw.kind.trim() : "brokerage";
    if (!KINDS.has(kind))
      return { ok: false, error: `${where}.kind must be one of: ${[...KINDS].join(", ")}` };

    const currency =
      typeof raw.currency === "string" && /^[A-Z]{3}$/.test(raw.currency)
        ? raw.currency
        : "USD";

    const cash = centsOf(raw.cashCents ?? 0, `${where}.cashCents`);
    if (typeof cash === "string") return { ok: false, error: cash };
    if (cash < 0) return { ok: false, error: `${where}.cashCents cannot be negative` };

    if (!Array.isArray(raw.positions))
      return { ok: false, error: `${where}.positions must be an array` };
    if (raw.positions.length > MAX_POSITIONS)
      return { ok: false, error: `${where}.positions exceeds ${MAX_POSITIONS}` };

    const positions: IngestPosition[] = [];
    const seenSymbols = new Set<string>();

    for (const [j, p] of raw.positions.entries()) {
      const pw = `${where}.positions[${j}]`;
      if (!isPlainObject(p)) return { ok: false, error: `${pw} must be an object` };

      const symbol = typeof p.symbol === "string" ? p.symbol.trim().toUpperCase() : "";
      if (!/^[A-Z0-9][A-Z0-9.\-]{0,11}$/.test(symbol))
        return { ok: false, error: `${pw}.symbol is not a ticker` };
      if (seenSymbols.has(symbol))
        return { ok: false, error: `${pw} duplicates symbol ${symbol}` };
      seenSymbols.add(symbol);

      const q = quantityOf(p.quantity);
      if (typeof q !== "string") return { ok: false, error: `${pw}.${q.error}` };

      const costBasis = centsOf(p.costBasisCents, `${pw}.costBasisCents`);
      if (typeof costBasis === "string") return { ok: false, error: costBasis };
      if (costBasis < 0)
        return { ok: false, error: `${pw}.costBasisCents cannot be negative` };

      const marketValue = centsOf(p.marketValueCents, `${pw}.marketValueCents`);
      if (typeof marketValue === "string") return { ok: false, error: marketValue };
      if (marketValue < 0)
        return { ok: false, error: `${pw}.marketValueCents cannot be negative` };

      const pname = typeof p.name === "string" ? p.name.trim().slice(0, 120) : "";

      positions.push({
        symbol,
        name: pname,
        quantity: q,
        costBasisCents: costBasis,
        marketValueCents: marketValue,
      });
    }

    accounts.push({ name, institution, kind, currency, cashCents: cash, positions });
  }

  return { ok: true, value: { asOf, accounts } };
}

export interface IngestResult {
  asOf: string;
  accounts: Array<{
    id: number;
    name: string;
    positions: number;
    marketValueCents: number;
    cashCents: number;
    balanceCents: number;
  }>;
  positionsWritten: number;
}

/**
 * Write the snapshot. Upserts throughout, so a second run in the same
 * morning replaces the day instead of doubling it.
 */
export async function ingestHoldings(payload: IngestPayload): Promise<IngestResult> {
  const out: IngestResult = { asOf: payload.asOf, accounts: [], positionsWritten: 0 };

  for (const acct of payload.accounts) {
    const [row] = await db
      .insert(financeAccounts)
      .values({
        name: acct.name,
        institution: acct.institution,
        kind: acct.kind,
        currency: acct.currency,
      })
      .onConflictDoUpdate({
        target: [financeAccounts.name, financeAccounts.institution],
        // The kind can legitimately be corrected later; the id must not move,
        // because every holding and balance hangs off it.
        set: { kind: acct.kind, currency: acct.currency },
      })
      .returning({ id: financeAccounts.id });

    const accountId = row.id;

    if (acct.positions.length) {
      await db
        .insert(holdings)
        .values(
          acct.positions.map((p) => ({
            accountId,
            symbol: p.symbol,
            name: p.name,
            quantity: p.quantity,
            costBasisCents: p.costBasisCents,
            marketValueCents: p.marketValueCents,
            asOf: payload.asOf,
          }))
        )
        .onConflictDoUpdate({
          target: [holdings.accountId, holdings.symbol, holdings.asOf],
          set: {
            quantity: sql`excluded.quantity`,
            costBasisCents: sql`excluded.cost_basis_cents`,
            marketValueCents: sql`excluded.market_value_cents`,
            name: sql`excluded.name`,
          },
        });
    }

    const marketValueCents = acct.positions.reduce((n, p) => n + p.marketValueCents, 0);
    const balanceCents = marketValueCents + acct.cashCents;

    await db
      .insert(accountBalances)
      .values({ accountId, asOf: payload.asOf, balanceCents })
      .onConflictDoUpdate({
        target: [accountBalances.accountId, accountBalances.asOf],
        set: { balanceCents: sql`excluded.balance_cents` },
      });

    out.accounts.push({
      id: accountId,
      name: acct.name,
      positions: acct.positions.length,
      marketValueCents,
      cashCents: acct.cashCents,
      balanceCents,
    });
    out.positionsWritten += acct.positions.length;
  }

  return out;
}
