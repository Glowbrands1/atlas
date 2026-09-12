import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * a.83 - the spend counter, rewritten against the shape Anthropic's Admin API
 * actually returns rather than the one a.79 assumed.
 *
 * a.79's suites were green and mutation-checked, and both folds were wrong,
 * because every fixture in them was hand-written in the assumed shape. Nothing
 * in the file ever compared that assumption against a real response. So the
 * fixtures below are DAY BUCKETS WITH A NESTED results[], copied from the
 * vendor reference, and the flat-row cases are kept only as explicit
 * backwards-compatibility tests rather than as the primary shape.
 *
 * The other silent failures here are arithmetic: a projection that charges the
 * anchor day twice, a burn rate that counts the half-finished current day, a
 * cost row read in cents. None of those throw either - and a.83 shipped the
 * cents one in reverse: `amount` read as dollars, a panel 100x the Console.
 * The unit-pin describe block below is what was missing.
 */

vi.mock("@/db", () => ({ db: { execute: vi.fn(async () => []) } }));

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const { foldCost, foldUsage, flattenBuckets, shapeBroken, project, fetchCost, fetchUsage, spendConfigured } =
  await import("../claudespend");

beforeEach(() => {
  fetchMock.mockReset();
  delete process.env.ANTHROPIC_ADMIN_KEY;
});

// ── the real response shape ──────────────────────────────────────────────

const COST_BUCKETS = [
  {
    starting_at: "2026-08-20T00:00:00Z",
    ending_at: "2026-08-21T00:00:00Z",
    results: [
      { amount: "150.00000", currency: "USD", description: "Claude Opus 5 - Token Usage", model: "claude-opus-5", cost_type: "tokens", token_type: "uncached_input_tokens" },
      { amount: "25.00000", currency: "USD", description: "Claude Sonnet 5 - Token Usage", model: null, cost_type: "tokens", token_type: "output_tokens" },
    ],
  },
  {
    starting_at: "2026-08-21T00:00:00Z",
    ending_at: "2026-08-22T00:00:00Z",
    results: [{ amount: "300", currency: "USD", description: "Claude Opus 5 - Token Usage", model: "claude-opus-5" }],
  },
];

const USAGE_BUCKETS = [
  {
    starting_at: "2026-08-20T00:00:00Z",
    ending_at: "2026-08-21T00:00:00Z",
    results: [
      {
        model: "claude-opus-5",
        uncached_input_tokens: 10,
        cache_read_input_tokens: 5,
        output_tokens: 2,
        cache_creation: { ephemeral_5m_input_tokens: 500, ephemeral_1h_input_tokens: 1000 },
      },
      { model: "claude-opus-5", uncached_input_tokens: 1, output_tokens: 1 },
    ],
  },
];

describe("flattenBuckets - the unwrap a.79 never did", () => {
  it("stamps every nested result with its bucket's day", () => {
    const rows = flattenBuckets<{ amount?: string }>(COST_BUCKETS);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.date)).toEqual(["2026-08-20", "2026-08-20", "2026-08-21"]);
    expect(rows[0].amount).toBe("150.00000");
  });

  it("takes the day from starting_at, NOT from any field on the result", () => {
    // The property, not the example: no result element carries a date of its
    // own, so a fold reading r.date off the raw element gets nothing. This is
    // the assertion whose absence cost three sessions.
    for (const b of COST_BUCKETS) for (const r of b.results) expect("date" in r).toBe(false);
    expect(flattenBuckets(COST_BUCKETS).every((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date))).toBe(true);
  });

  it("passes a flat dated row through unchanged", () => {
    expect(flattenBuckets<{ amount_usd?: string }>([{ date: "2026-08-20", amount_usd: "1" }])).toEqual([
      { date: "2026-08-20", amount_usd: "1" },
    ]);
  });

  it("ignores a bucket with no day and a result that is not an object", () => {
    expect(flattenBuckets([{ results: [{ amount: "1" }] }, null, 7])).toEqual([]);
    expect(flattenBuckets([{ starting_at: "2026-08-20T00:00:00Z", results: [null, 5, { amount: "1" }] }])).toEqual([
      { amount: "1", date: "2026-08-20" },
    ]);
  });
});

describe("foldCost", () => {
  it("reads `amount` off the real bucket shape and keeps the per-model split", () => {
    expect(foldCost(flattenBuckets(COST_BUCKETS))).toEqual([
      { date: "2026-08-20", usd: 1.75, byModel: { "claude-opus-5": 1.5, "Claude Sonnet 5": 0.25 } },
      { date: "2026-08-21", usd: 3, byModel: { "claude-opus-5": 3 } },
    ]);
  });

  it("still accepts the flat `amount_usd` row, and ignores no-date and bad-amount rows", () => {
    expect(
      foldCost(flattenBuckets([{ date: "2026-08-20", amount: "200" }, { amount_usd: "9" }, { date: "2026-08-20", amount_usd: "x" }]))
    ).toEqual([{ date: "2026-08-20", usd: 2, byModel: { other: 2 } }]);
  });

  it("a flat row with BOTH fields is read as cents off `amount`, not dollars off `amount_usd`", () => {
    expect(foldCost(flattenBuckets([{ date: "2026-08-20", amount: "500", amount_usd: "9" }]))).toEqual([
      { date: "2026-08-20", usd: 5, byModel: { other: 5 } },
    ]);
  });

  it("a row with NO recognised amount field folds to nothing, not to a $0 day", () => {
    // The difference between "this day cost nothing" and "this build cannot
    // read this row" is the whole point of the a.83 fix.
    expect(foldCost(flattenBuckets([{ starting_at: "2026-08-20T00:00:00Z", results: [{ cost_in_cents: 150 }] }]))).toEqual([]);
    expect(foldCost(flattenBuckets([{ starting_at: "2026-08-20T00:00:00Z", results: [{ amount: "0" }] }]))).toEqual([
      { date: "2026-08-20", usd: 0, byModel: { other: 0 } },
    ]);
  });
});

describe("the dollars are cents - pinned against the Console (E14/S34)", () => {
  // Real rows, real corroboration. On 2026-08-22 the Owner's Console read $62.20
  // month-to-date while this fold, believing `amount` was USD, said $6,214.68
  // over 30 days - a clean ~100x. And the vendor's own row for 2026-08-05,
  // amount "5.9566" against 29,783 uncached Sonnet 5 input tokens, is exactly
  // Sonnet 5's published $2/M *in cents*. Cents in, dollars out.
  it("reads the real 2026-08-05 row as six hundredths of a dollar, not six dollars", () => {
    const days = foldCost(
      flattenBuckets([
        {
          starting_at: "2026-08-05T00:00:00Z",
          ending_at: "2026-08-06T00:00:00Z",
          results: [
            { amount: "5.9566", currency: "USD", description: "Claude Sonnet 5 - Input Tokens", model: null, cost_type: "tokens", token_type: "uncached_input_tokens" },
          ],
        },
      ])
    );
    expect(days).toEqual([{ date: "2026-08-05", usd: 0.06, byModel: { "Claude Sonnet 5 - Input Tokens": 0.06 } }]);
  });

  it("the day a.83 folded to $1,865.41 is really $18.65", () => {
    const days = foldCost(
      flattenBuckets([
        { starting_at: "2026-08-18T00:00:00Z", results: [{ amount: "1865.41", currency: "USD", description: "Claude Opus 5 - Token Usage" }] },
      ])
    );
    expect(days).toEqual([{ date: "2026-08-18", usd: 18.65, byModel: { "Claude Opus 5": 18.65 } }]);
  });

  it("amount_usd (the a.79 back-compat field) is whole dollars and is NOT divided", () => {
    expect(foldCost(flattenBuckets([{ date: "2026-08-20", amount_usd: "2" }]))).toEqual([
      { date: "2026-08-20", usd: 2, byModel: { other: 2 } },
    ]);
  });
});

describe("foldUsage", () => {
  it("reads cache_read_input_tokens and sums both cache_creation buckets", () => {
    expect(foldUsage(flattenBuckets(USAGE_BUCKETS))).toEqual([
      { date: "2026-08-20", model: "claude-opus-5", uncached: 11, cached: 5, cacheCreate: 1500, output: 3 },
    ]);
  });

  it("still accepts the flat a.79 field names", () => {
    expect(
      foldUsage(
        flattenBuckets([
          { date: "2026-08-20", model: "m", uncached_input_tokens: 10, cached_input_tokens: 5, cache_creation_input_tokens: 1, output_tokens: 2 },
        ])
      )
    ).toEqual([{ date: "2026-08-20", model: "m", uncached: 10, cached: 5, cacheCreate: 1, output: 2 }]);
  });

  it("a row carrying none of the known token fields folds to nothing", () => {
    expect(foldUsage(flattenBuckets([{ starting_at: "2026-08-20T00:00:00Z", results: [{ input_toks: 5 }] }]))).toEqual([]);
  });
});

describe("shapeBroken - the state that used to be silence", () => {
  it("is true only when rows came back and none of them parsed", () => {
    expect(shapeBroken({ report: "r", buckets: 30, rows: 412, parsed: 0, sample: "{}" })).toBe(true);
    expect(shapeBroken({ report: "r", buckets: 30, rows: 0, parsed: 0, sample: null })).toBe(false); // idle account
    expect(shapeBroken({ report: "r", buckets: 30, rows: 412, parsed: 30, sample: "{}" })).toBe(false);
  });

  it("fetchCost reports a shape it cannot read instead of an empty series", async () => {
    process.env.ANTHROPIC_ADMIN_KEY = "sk-ant-admin-test";
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [{ starting_at: "2026-08-20T00:00:00Z", results: [{ cost_in_cents: 150 }] }],
        has_more: false,
        next_page: null,
      }),
    });
    const r = await fetchCost(11);
    expect(r.days).toEqual([]);
    expect(shapeBroken(r.diag)).toBe(true);
    expect(r.diag.rows).toBe(1);
    expect(r.diag.sample).toContain("cost_in_cents");
  });

  it("an account with genuinely no usage is NOT reported as broken", async () => {
    process.env.ANTHROPIC_ADMIN_KEY = "sk-ant-admin-test";
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: [{ starting_at: "2026-08-20T00:00:00Z", results: [] }], has_more: false, next_page: null }),
    });
    const r = await fetchUsage(12);
    expect(r.tokens).toEqual([]);
    expect(shapeBroken(r.diag)).toBe(false);
    expect(r.diag.buckets).toBe(1);
  });
});

describe("project - the refill date", () => {
  const days = [
    { date: "2026-08-15", usd: 10, byModel: {} },
    { date: "2026-08-16", usd: 10, byModel: {} },
    { date: "2026-08-17", usd: 10, byModel: {} },
    { date: "2026-08-18", usd: 10, byModel: {} },
    { date: "2026-08-19", usd: 10, byModel: {} },
    { date: "2026-08-20", usd: 10, byModel: {} },
    { date: "2026-08-21", usd: 10, byModel: {} },
    { date: "2026-08-22", usd: 4, byModel: {} }, // today, half done
  ];
  const now = new Date("2026-08-22T12:00:00Z");

  it("burn rate is the last seven COMPLETE days, not the half-finished one", () => {
    const p = project(100, "2026-08-22T00:00:00Z", days, now);
    expect(p.dailyBurn7d).toBe(10);
  });

  it("spend since the anchor is pro-rated on the anchor day", () => {
    // anchored at 18:00 on the 21st: 25% of that day's $10 plus all of today's $4
    const p = project(100, "2026-08-21T18:00:00Z", days, now);
    expect(p.spentSince).toBe(6.5);
    expect(p.remaining).toBe(93.5);
    expect(p.daysLeft).toBe(9);
    expect(p.refillDate).toBe("2026-08-31");
  });

  it("an anchor from before the window counts the whole window", () => {
    const p = project(100, "2026-08-01T00:00:00Z", days, now);
    expect(p.spentSince).toBe(74);
  });

  it("zero burn means no date, not a date at infinity", () => {
    const p = project(50, "2026-08-22T00:00:00Z", [], now);
    expect(p.daysLeft).toBeNull();
    expect(p.refillDate).toBeNull();
  });

  it("an overdrawn balance reads as zero days left", () => {
    const p = project(5, "2026-08-01T00:00:00Z", days, now);
    expect(p.remaining).toBeLessThan(0);
    expect(p.daysLeft).toBe(0);
  });
});

describe("the admin key", () => {
  it("is not configured by default and fetchCost refuses rather than calling out", async () => {
    expect(spendConfigured()).toBe(false);
    await expect(fetchCost(7)).rejects.toThrow(/ANTHROPIC_ADMIN_KEY/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the key as x-api-key, never in the URL, and follows pagination", async () => {
    process.env.ANTHROPIC_ADMIN_KEY = "sk-ant-admin-test";
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [{ starting_at: "2026-08-20T00:00:00Z", results: [{ amount: "1" }] }],
          has_more: true,
          next_page: "p2",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [{ starting_at: "2026-08-21T00:00:00Z", results: [{ amount: "2" }] }],
          has_more: false,
          next_page: null,
        }),
      });
    const r = await fetchCost(3);
    expect(r.days.map((d) => d.usd)).toEqual([0.01, 0.02]);
    expect(r.diag.buckets).toBe(2);
    expect(r.diag.parsed).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).not.toContain("sk-ant");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("sk-ant-admin-test");
    expect(String(fetchMock.mock.calls[1][0])).toContain("page=p2");
  });
});
