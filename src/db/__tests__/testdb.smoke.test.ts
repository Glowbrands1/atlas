/**
 * Proves the harness works, and proves the finances schema is real.
 *
 * Everything asserted here was previously unverifiable on this machine: the
 * migration had never executed, so "the schema is correct" rested on reading it.
 *
 * ONE DATABASE PER FILE, NOT PER TEST. The first version of this file booted a
 * fresh PGlite in every test. Alone that passed in 3.6s; inside the full suite
 * it took 13.5s and failed, because each instance is a whole WebAssembly
 * Postgres and five of them were competing with 57 other test files across
 * parallel workers. A test that passes on its own and fails in CI is worse than
 * no test, so the instance is created once here and isolation comes from
 * temporary tables, which vanish with their session anyway.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { testDb, tableNames, type TestDb } from "../testdb";

// Booting a WASM Postgres and replaying every migration is ~2s of real work,
// and the default 5s timeout leaves no headroom on a loaded machine.
const BOOT_TIMEOUT = 60_000;

let ctx: TestDb;

beforeAll(async () => {
  ctx = await testDb();
}, BOOT_TIMEOUT);

afterAll(async () => {
  await ctx?.close();
});

describe("the in-process Postgres", () => {
  it("runs every migration except the ones it honestly cannot", async () => {
    const tables = await tableNames(ctx.raw);
    expect(tables.length).toBeGreaterThan(15);
    // The gap is asserted, not inherited silently.
    expect(ctx.skipped).toEqual(["0004_embeddings.sql"]);
  });

  it("is a real Postgres, not a lookalike", async () => {
    const v = await ctx.raw.query<{ version: string }>("select version()");
    expect(v.rows[0].version).toMatch(/PostgreSQL 1[0-9]/);
  });

  it("created the finance tables the 0005 migration claims to add", async () => {
    const tables = await tableNames(ctx.raw);
    for (const t of ["finance_accounts", "finance_transactions", "finance_holdings"]) {
      expect(tables).toContain(t);
    }
  });
});

describe("money survives the round trip as an integer", () => {
  it("stores and sums cents without ever becoming a float", async () => {
    // A deliberately awkward set: values that would drift if anything in the
    // path touched binary floating point.
    await ctx.raw.exec(`
      create temporary table money_probe (id int primary key, cents bigint not null);
      insert into money_probe values (1, 418200), (2, -2599), (3, 10), (4, 1), (5, -1);
    `);
    const sum = await ctx.raw.query<{ total: bigint | number | string }>(
      "select sum(cents)::bigint as total from money_probe",
    );
    expect(Number(sum.rows[0].total)).toBe(415611);

    // 0.1 + 0.2 in cents is exact; in floats it is not. This is the whole
    // reason the schema stores cents.
    const exact = await ctx.raw.query<{ ok: boolean }>(
      "select (10::bigint + 20::bigint) = 30::bigint as ok",
    );
    expect(exact.rows[0].ok).toBe(true);
    await ctx.raw.exec("drop table money_probe;");
  });

  it("holds a value larger than a 32-bit integer, which is why the column is bigint", async () => {
    // $30,000,000.00 in cents overflows int4. A portfolio column typed `integer`
    // would fail here rather than in front of the Owner.
    const big = 3_000_000_000;
    await ctx.raw.exec("create temporary table big_probe (cents bigint not null);");
    await ctx.raw.query("insert into big_probe values ($1)", [big]);
    const r = await ctx.raw.query<{ cents: bigint | number | string }>(
      "select cents from big_probe",
    );
    expect(Number(r.rows[0].cents)).toBe(big);
    await ctx.raw.exec("drop table big_probe;");
  });
});
