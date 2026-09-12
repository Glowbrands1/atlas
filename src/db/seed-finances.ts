/**
 * Writes the synthetic books into the database. The generator itself is pure
 * and lives in src/lib/synthetic-books.ts.
 *
 * Run it directly:  npx tsx src/db/seed-finances.ts
 *
 * There is no `require.main === module` guard, and that is deliberate rather
 * than an omission: this project is ESM, `require` is not defined, and the
 * guard threw a ReferenceError on import instead of doing nothing. The
 * repo's other seed (src/db/seed.ts) runs at module scope for the same
 * reason, so this matches it. Nothing imports this file — importing it runs
 * it, which is what a seed script is.
 *
 * RE-RUNNING IT IS SAFE, and it took a real unique index to make that true
 * rather than merely claimed. finance_accounts originally had only a serial
 * primary key, which can never conflict — so onConflictDoNothing was
 * unreachable, every run inserted a fresh set of accounts, and because the
 * child tables' unique indexes are all scoped by account_id, none of those
 * fired either. Seeding twice doubled every figure on the page including net
 * worth. 0006 adds the natural key on (name, institution); this file is only
 * idempotent because that index exists.
 *
 * IT REFUSES TO RUN AGAINST ANYTHING THAT LOOKS LIKE PRODUCTION. A synthetic
 * seed pointed at a real DATABASE_URL writes invented money into the hub the Owner
 * actually reads. There is no undo, and the rows are indistinguishable from
 * real ones once they land. Set SEED_FINANCES_CONFIRM=1 to override.
 */

import { db, financeAccounts, accountBalances, financeTransactions, holdings } from "./index";
import { generateBooks } from "../lib/synthetic-books";

//
// The only part of this file that touches the database. Accounts are
// inserted one at a time to get their real ids back in a way that can't be
// scrambled by Postgres's unspecified RETURNING order on a multi-row
// INSERT; the three child tables are then bulk-inserted against those ids.

/**
 * A connection string that is not obviously a local development database.
 * Deliberately a denylist-by-default: anything that is not clearly localhost
 * is treated as production, because the failure is one-way.
 */
function looksLikeProduction(url: string): boolean {
  return !/^postgres(ql)?:\/\/[^@]*@?(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|\/)/i.test(
    url
  );
}

async function main() {
  const url = process.env.DATABASE_URL ?? "postgres://atlas:atlas_dev@localhost:5432/atlas";
  if (looksLikeProduction(url) && process.env.SEED_FINANCES_CONFIRM !== "1") {
    console.error(
      "Refusing to seed synthetic finances into a non-local database.\n" +
        "DATABASE_URL does not look like localhost. If you really mean it, re-run with\n" +
        "  SEED_FINANCES_CONFIRM=1 npx tsx src/db/seed-finances.ts"
    );
    process.exit(1);
  }
  const books = generateBooks();

  const accountIdByKey = new Map<string, number>();
  for (const a of books.accounts) {
    const [row] = await db
      .insert(financeAccounts)
      .values({
        name: a.name,
        institution: a.institution,
        kind: a.kind,
        currency: "USD",
        // closedAt column is a real timestamp, not the string mode used
        // elsewhere in this file. "YYYY-MM-DD" parses as UTC midnight per
        // spec (no local zone involved), so this is safe here even though
        // hand-built date strings are the rule everywhere else in this file
        // — this is the one place a Date object is the correct output, not
        // something rendered back to a person.
        closedAt: a.closedAt ? new Date(a.closedAt) : null,
      })
      .onConflictDoNothing()
      .returning({ id: financeAccounts.id });
    if (!row) throw new Error(`finance account insert did not return an id for "${a.key}"`);
    accountIdByKey.set(a.key, row.id);
  }

  const resolveId = (key: string): number => {
    const id = accountIdByKey.get(key);
    if (id === undefined) throw new Error(`unknown synthetic account key "${key}"`);
    return id;
  };

  if (books.balances.length) {
    await db
      .insert(accountBalances)
      .values(
        books.balances.map((b) => ({
          accountId: resolveId(b.accountKey),
          asOf: b.asOf,
          balanceCents: b.balanceCents,
        }))
      )
      .onConflictDoNothing();
  }

  if (books.transactions.length) {
    await db
      .insert(financeTransactions)
      .values(
        books.transactions.map((t) => ({
          accountId: resolveId(t.accountKey),
          postedAt: t.postedAt,
          description: t.description,
          merchant: t.merchant,
          category: t.category,
          amountCents: t.amountCents,
          pending: t.pending,
          reviewed: t.reviewed,
        }))
      )
      .onConflictDoNothing();
  }

  if (books.holdings.length) {
    await db
      .insert(holdings)
      .values(
        books.holdings.map((h) => ({
          accountId: resolveId(h.accountKey),
          symbol: h.symbol,
          name: h.name,
          quantity: h.quantity,
          costBasisCents: h.costBasisCents,
          marketValueCents: h.marketValueCents,
          asOf: h.asOf,
        }))
      )
      .onConflictDoNothing();
  }

  console.log(
    `Seeded ${books.accounts.length} accounts, ${books.balances.length} balances, ${books.transactions.length} transactions, ${books.holdings.length} holdings.`
  );
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
