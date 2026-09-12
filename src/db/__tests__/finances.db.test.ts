/**
 * The claims this project could only reason about, executed.
 *
 * Everything here was previously argued from reading the SQL. Each one had
 * already been asserted in a comment — and one of those comments was FALSE
 * for two commits: the seed's header promised that re-running it was safe
 * when the ON CONFLICT it relied on could never fire.
 *
 * ONE DATABASE PER FILE, in beforeAll. A fresh PGlite per test is a whole
 * WebAssembly Postgres; five of them competing with the rest of the suite
 * across parallel workers turns a 3.6s file into a 13.5s failure. Isolation
 * comes from cleaning up the rows each test inserts.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { sql } from "drizzle-orm";
import { testDb, type TestDb } from "../testdb";
import {
  accountBalances,
  councilSessions,
  councilTurns,
  financeAccounts,
} from "../schema";

const BOOT_TIMEOUT = 60_000;

let ctx: TestDb;

beforeAll(async () => {
  ctx = await testDb();
}, BOOT_TIMEOUT);

afterAll(async () => {
  await ctx?.close();
});

/** Column types straight from the catalogue, so a claim about a column is checked against the column. */
async function columns(table: string): Promise<Record<string, string>> {
  const r = await ctx.raw.query<{ column_name: string; data_type: string }>(
    `select column_name, data_type from information_schema.columns
     where table_schema = 'public' and table_name = $1`,
    [table]
  );
  return Object.fromEntries(r.rows.map((c) => [c.column_name, c.data_type]));
}

describe("0006 — the council timing migration, actually run", () => {
  it("added ms and round to council_turns", async () => {
    // This migration had never executed anywhere when it was written.
    const cols = await columns("council_turns");
    expect(cols.ms).toBe("integer");
    expect(cols.round).toBe("integer");
  });

  it("left them NULLABLE, because absent and zero are different facts", async () => {
    // A session recorded before the column existed genuinely has no timing.
    // Defaulting to 0 would claim those seats answered instantly, and this
    // table is the evidence base for a scored trial.
    const r = await ctx.raw.query<{ column_name: string; is_nullable: string }>(
      `select column_name, is_nullable from information_schema.columns
       where table_name = 'council_turns' and column_name in ('ms','round')`
    );
    for (const row of r.rows) expect(row.is_nullable).toBe("YES");
  });

  it("round-trips a timed turn, and an untimed one, through drizzle", async () => {
    const [session] = await ctx.db
      .insert(councilSessions)
      .values({ question: "does 0006 work", mode: "council" })
      .returning({ id: councilSessions.id });

    await ctx.db.insert(councilTurns).values([
      { sessionId: session.id, speaker: "mistral", model: "m", role: "advisor", content: "slow", ok: true, ms: 7700, round: 1 },
      { sessionId: session.id, speaker: "openai", model: "g", role: "advisor", content: "old row", ok: true },
    ]);

    const rows = await ctx.db
      .select()
      .from(councilTurns)
      .where(sql`${councilTurns.sessionId} = ${session.id}`)
      .orderBy(councilTurns.id);

    expect(rows[0].ms).toBe(7700);
    expect(rows[0].round).toBe(1);
    // Not 0. The distinction the migration exists to preserve.
    expect(rows[1].ms).toBeNull();
    expect(rows[1].round).toBeNull();

    await ctx.db.delete(councilSessions).where(sql`${councilSessions.id} = ${session.id}`);
  });
});

describe("the seed is idempotent, which it was not", () => {
  afterAll(async () => {
    await ctx.raw.exec("delete from finance_accounts;");
  });

  it("refuses a duplicate account on the natural key", async () => {
    // 0005 gave finance_accounts only a serial primary key, and a serial can
    // never conflict — so the seed's onConflictDoNothing was unreachable and
    // running it twice doubled every figure on the page, net worth included.
    const values = { name: "Northgate Checking", institution: "Northgate Bank", kind: "checking" };
    await ctx.db.insert(financeAccounts).values(values).onConflictDoNothing();
    await ctx.db.insert(financeAccounts).values(values).onConflictDoNothing();

    const rows = await ctx.db.select().from(financeAccounts);
    expect(rows).toHaveLength(1);
  });

  it("still allows the same account NAME at a different institution", async () => {
    // The key is (name, institution). Two people can both bank at "Checking".
    await ctx.db
      .insert(financeAccounts)
      .values({ name: "Northgate Checking", institution: "Somewhere Else", kind: "checking" })
      .onConflictDoNothing();
    const rows = await ctx.db.select().from(financeAccounts);
    expect(rows).toHaveLength(2);
  });
});

describe("balances: the dormant-account bug, at the database", () => {
  let openId = 0;
  let dormantId = 0;

  beforeAll(async () => {
    const inserted = await ctx.db
      .insert(financeAccounts)
      .values([
        { name: "Live Checking", institution: "Probe Bank", kind: "checking" },
        { name: "Dormant CD", institution: "Probe Bank", kind: "savings" },
      ])
      .returning({ id: financeAccounts.id, name: financeAccounts.name });
    openId = inserted.find((a) => a.name === "Live Checking")!.id;
    dormantId = inserted.find((a) => a.name === "Dormant CD")!.id;

    await ctx.db.insert(accountBalances).values([
      { accountId: openId, asOf: "2026-08-24", balanceCents: 412_300 },
      // Last measured well outside any 190-day window.
      { accountId: dormantId, asOf: "2024-01-05", balanceCents: 1_500_000 },
    ]);
  });

  afterAll(async () => {
    await ctx.raw.exec("delete from finance_accounts;");
  });

  it("the WINDOWED query loses the dormant account — the original bug", async () => {
    // This is what loadFinances used to do for the balance map. The account
    // dropped out of net worth entirely AND rendered as a confident $0.00.
    const r = await ctx.raw.query<{ account_id: number }>(
      "select distinct account_id from account_balances where as_of >= '2026-02-15'"
    );
    const ids = r.rows.map((x) => Number(x.account_id));
    expect(ids).toContain(openId);
    expect(ids).not.toContain(dormantId);
  });

  it("the DISTINCT ON query keeps it, with its real balance", async () => {
    // The fix, executed rather than reasoned about.
    const r = await ctx.raw.query<{
      account_id: number;
      as_of: string;
      balance_cents: string | number;
    }>(
      `SELECT DISTINCT ON (account_id) account_id, as_of, balance_cents
       FROM account_balances ORDER BY account_id, as_of DESC`
    );
    const byId = Object.fromEntries(
      r.rows.map((x) => [Number(x.account_id), Number(x.balance_cents)])
    );
    expect(byId[openId]).toBe(412_300);
    expect(byId[dormantId]).toBe(1_500_000);
  });

  it("DISTINCT ON really does take the NEWEST row per account", async () => {
    await ctx.db.insert(accountBalances).values([
      { accountId: openId, asOf: "2026-08-20", balanceCents: 111 },
      { accountId: openId, asOf: "2026-08-22", balanceCents: 222 },
    ]);
    const r = await ctx.raw.query<{ balance_cents: string | number }>(
      `SELECT DISTINCT ON (account_id) balance_cents FROM account_balances
       WHERE account_id = $1 ORDER BY account_id, as_of DESC`,
      [openId]
    );
    expect(Number(r.rows[0].balance_cents)).toBe(412_300);
  });

  it("one balance per account per day is enforced, not hoped for", async () => {
    // The unique index is what stops an importer re-run from doubling the
    // history and growing a step in the chart nobody can explain.
    await expect(
      ctx.db
        .insert(accountBalances)
        .values({ accountId: openId, asOf: "2026-08-24", balanceCents: 999 })
    ).rejects.toThrow();
  });
});

describe("open accounts sort first, which the obvious ORDER BY does not do", () => {
  beforeAll(async () => {
    await ctx.db.insert(financeAccounts).values([
      { name: "Closed Loan", institution: "Probe", kind: "loan", closedAt: new Date("2026-08-03") },
      { name: "Open Checking", institution: "Probe", kind: "checking" },
    ]);
  });
  afterAll(async () => {
    await ctx.raw.exec("delete from finance_accounts;");
  });

  it("ORDER BY closed_at puts CLOSED accounts first — Postgres sorts NULLS LAST", async () => {
    // The bug, demonstrated against the real planner rather than argued from
    // the docs. It also meant the page took its CURRENCY from a closed account.
    const rows = await ctx.db
      .select({ name: financeAccounts.name })
      .from(financeAccounts)
      .orderBy(financeAccounts.closedAt, financeAccounts.id);
    expect(rows[0].name).toBe("Closed Loan");
  });

  it("sorting on the predicate puts OPEN accounts first", async () => {
    const rows = await ctx.db
      .select({ name: financeAccounts.name })
      .from(financeAccounts)
      .orderBy(sql`(${financeAccounts.closedAt} IS NULL) DESC`, financeAccounts.id);
    expect(rows[0].name).toBe("Open Checking");
  });
});
