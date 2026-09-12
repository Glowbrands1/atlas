import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseHoldingsPayload } from "../holdings-ingest";

/**
 * s11. The holdings importer is the only write on the Finances page that
 * touches money, and it takes its input from outside the app. A wrong number
 * here does not throw — it renders, sums, and draws a chart, and nobody finds
 * out. So the tests are mostly about what the validator REFUSES.
 */
const day = (offset = 0) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

const position = (over: Record<string, unknown> = {}) => ({
  symbol: "VOO",
  name: "Vanguard S&P 500 ETF",
  quantity: "7.737858",
  costBasisCents: 491_567,
  marketValueCents: 505_000,
  ...over,
});

const payload = (over: Record<string, unknown> = {}) => ({
  asOf: day(),
  accounts: [
    {
      name: "Individual",
      institution: "Brokerage",
      kind: "brokerage",
      cashCents: 83_632,
      positions: [position()],
    },
  ],
  ...over,
});

const ok = (body: unknown) => {
  const r = parseHoldingsPayload(body);
  if (!r.ok) throw new Error("expected ok, got: " + r.error);
  return r.value;
};
const err = (body: unknown) => {
  const r = parseHoldingsPayload(body);
  if (r.ok) throw new Error("expected a rejection, got ok");
  return r.error;
};

describe("a good snapshot goes through unchanged", () => {
  it("accepts the shape the daily job sends", () => {
    const v = ok(payload());
    expect(v.accounts).toHaveLength(1);
    expect(v.accounts[0].positions[0].symbol).toBe("VOO");
    expect(v.accounts[0].cashCents).toBe(83_632);
  });

  it("keeps quantity as a STRING, to the digit", () => {
    // numeric(20,8) in Postgres. 7.737858 through a float and back is not
    // guaranteed to be 7.737858, and fractional shares are the norm here.
    const v = ok(payload());
    expect(v.accounts[0].positions[0].quantity).toBe("7.737858");
    expect(typeof v.accounts[0].positions[0].quantity).toBe("string");
  });

  it("uppercases and trims a ticker", () => {
    const v = ok({
      ...payload(),
      accounts: [
        { ...payload().accounts[0], positions: [position({ symbol: " brk.b " })] },
      ],
    });
    expect(v.accounts[0].positions[0].symbol).toBe("BRK.B");
  });

  it("defaults cash to zero and currency to USD rather than failing", () => {
    const a = { ...payload().accounts[0] } as Record<string, unknown>;
    delete a.cashCents;
    const v = ok({ ...payload(), accounts: [a] });
    expect(v.accounts[0].cashCents).toBe(0);
    expect(v.accounts[0].currency).toBe("USD");
  });
});

describe("it refuses anything it would have to guess about", () => {
  it("refuses a non-integer or non-numeric cents value instead of coercing", () => {
    // Number("12abc") is NaN and NaN sums to NaN, turning a column into
    // "NaN". Number("") is 0, which is worse, because 0 looks like an answer.
    expect(err({ ...payload(), accounts: [{ ...payload().accounts[0], positions: [position({ marketValueCents: "505000" })] }] })).toMatch(/must be a number/);
    expect(err({ ...payload(), accounts: [{ ...payload().accounts[0], positions: [position({ marketValueCents: 505_000.5 })] }] })).toMatch(/integer/);
    expect(err({ ...payload(), accounts: [{ ...payload().accounts[0], positions: [position({ costBasisCents: null })] }] })).toMatch(/must be a number/);
  });

  it("refuses a negative quantity, a zero quantity and too many decimals", () => {
    for (const q of ["-1", "0", "0.000000001", "abc", ""])
      expect(err({ ...payload(), accounts: [{ ...payload().accounts[0], positions: [position({ quantity: q })] }] }), q).toMatch(/quantity/);
  });

  it("refuses a negative market value or cost basis", () => {
    expect(err({ ...payload(), accounts: [{ ...payload().accounts[0], positions: [position({ marketValueCents: -1 })] }] })).toMatch(/negative/);
    expect(err({ ...payload(), accounts: [{ ...payload().accounts[0], positions: [position({ costBasisCents: -1 })] }] })).toMatch(/negative/);
  });

  it("refuses an implausibly large number — that is a typo, not a portfolio", () => {
    expect(err({ ...payload(), accounts: [{ ...payload().accounts[0], positions: [position({ marketValueCents: 1e15 })] }] })).toMatch(/implausibly large/);
  });

  it("refuses a date outside the sane window", () => {
    // A typo'd year writes a phantom point the net-worth chart draws a line
    // to, dated somewhere nobody would ever look.
    expect(err({ ...payload(), asOf: "2062-09-06" })).toMatch(/asOf/);
    expect(err({ ...payload(), asOf: day(-90) })).toMatch(/asOf/);
    expect(err({ ...payload(), asOf: "06-09-2026" })).toMatch(/asOf/);
    expect(err({ ...payload(), asOf: 20260906 })).toMatch(/asOf/);
  });

  it("allows tomorrow, because the job runs early and timezones exist", () => {
    expect(ok({ ...payload(), asOf: day(1) }).asOf).toBe(day(1));
  });

  it("refuses a duplicate symbol in one account", () => {
    expect(
      err({
        ...payload(),
        accounts: [{ ...payload().accounts[0], positions: [position(), position()] }],
      })
    ).toMatch(/duplicates symbol VOO/);
  });

  it("refuses two accounts that collide on the schema's natural key", () => {
    // (name, institution) is a unique index. Two of them in one payload
    // would have the second silently overwrite the first.
    expect(
      err({ ...payload(), accounts: [payload().accounts[0], payload().accounts[0]] })
    ).toMatch(/duplicates an earlier account/);
  });

  it("refuses an account kind that is not an investing account", () => {
    expect(err({ ...payload(), accounts: [{ ...payload().accounts[0], kind: "credit" }] })).toMatch(/kind must be one of/);
    expect(err({ ...payload(), accounts: [{ ...payload().accounts[0], kind: "loan" }] })).toMatch(/kind must be one of/);
  });

  it("refuses a ticker that is not a ticker", () => {
    for (const sym of ["", "  ", "TOOOOOOOOOOOOLONG", "A B", "<script>", "V;OO"])
      expect(err({ ...payload(), accounts: [{ ...payload().accounts[0], positions: [position({ symbol: sym })] }] }), sym).toMatch(/symbol/);
  });

  it("refuses an empty or missing accounts array", () => {
    expect(err({ ...payload(), accounts: [] })).toMatch(/non-empty/);
    expect(err({ asOf: day() })).toMatch(/non-empty/);
    expect(err(null)).toMatch(/object/);
    expect(err("hello")).toMatch(/object/);
  });

  it("names the exact field it rejected, so a failed run is diagnosable", () => {
    const e = err({
      ...payload(),
      accounts: [
        { ...payload().accounts[0], positions: [position(), position({ symbol: "AAPL", quantity: "nope" })] },
      ],
    });
    expect(e).toContain("accounts[0].positions[1]");
  });

  it("accepts an account with no positions — a cash-only day is real", () => {
    const v = ok({ ...payload(), accounts: [{ ...payload().accounts[0], positions: [] }] });
    expect(v.accounts[0].positions).toEqual([]);
  });
});

describe("the route and the writer keep their guarantees", () => {
  const SRC = (...p: string[]) =>
    readFileSync(fileURLToPath(new URL("../../" + p.join("/"), import.meta.url)), "utf8");
  // Comments here DISCUSS the secret this route refuses to accept, so the
  // assertions below run against code with comments stripped.
  const strip = (s: string) =>
    s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const route = strip(SRC("app", "api", "finances", "holdings", "route.ts"));
  const lib = SRC("lib", "holdings-ingest.ts");
  const proxy = SRC("proxy.ts");

  it("does NOT accept CRON_SECRET — that key also opens /api/admin/git", () => {
    expect(route).toContain("HOLDINGS_INGEST_SECRET");
    expect(route).not.toContain("CRON_SECRET");
    expect(route).not.toContain("assertPrivileged");
  });

  it("compares the secret in constant time", () => {
    expect(route).toContain("timingSafeStringEqual");
  });

  it("is checked at the edge AND in the route — the s06 lesson", () => {
    expect(proxy).toContain("HOLDINGS_INGEST_SECRET");
    expect(proxy).toContain('pathname === "/api/finances/holdings"');
  });

  it("validates before it writes, so a rejection cannot half-write", () => {
    // The CALL sites, not the import block, which lists them alphabetically.
    const validateAt = route.indexOf("parseHoldingsPayload(body)");
    const writeAt = route.indexOf("ingestHoldings(parsed.value)");
    expect(validateAt).toBeGreaterThan(-1);
    expect(writeAt).toBeGreaterThan(validateAt);
  });

  it("upserts on every natural key, so a second run replaces the day", () => {
    // A re-run of a seed once doubled every number on this page.
    expect(lib).toContain("onConflictDoUpdate");
    expect(lib).toMatch(/holdings\.accountId, holdings\.symbol, holdings\.asOf/);
    expect(lib).toMatch(/accountBalances\.accountId, accountBalances\.asOf/);
  });

  it("writes a balance as well as holdings, so net worth includes the brokerage", () => {
    // Holdings alone would show the positions and a net worth without
    // them in it.
    expect(lib).toContain("accountBalances");
    expect(lib).toMatch(/marketValueCents \+ acct\.cashCents/);
  });

  it("the page reads only the latest snapshot per position", () => {
    // Daily rows are the design; reading all of them would triple the
    // portfolio over a long weekend.
    const data = SRC("app", "(hub)", "finances", "data.ts");
    expect(data).toContain("DISTINCT ON (account_id, symbol)");
    expect(data).not.toMatch(/db\.select\(\)\.from\(holdingsTable\)/);
  });
});
