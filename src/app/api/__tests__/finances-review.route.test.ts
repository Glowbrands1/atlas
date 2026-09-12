import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * The only write /finances has, validated at the door.
 *
 * The data-access module is mocked, and that is the point rather than a
 * compromise: this route's whole job is deciding what is allowed THROUGH.
 * Running it against a real database would test Postgres. What actually
 * needs proving is that a string id, a string "false", a missing field or a
 * malformed body never reaches the writer — because each of those, coerced
 * instead of rejected, is a wrong value written with a 200 on the way back.
 */

const setTransactionReviewed = vi.fn<(...args: unknown[]) => Promise<boolean>>();

/*
 * VARIADIC ON PURPOSE. This was `(id, reviewed) => setTransactionReviewed(id,
 * reviewed)`, a fixed 2-arity wrapper that DROPPED every surplus argument
 * before the spy could record it — so the one test named for this file's
 * central guarantee ("no amount can be written here") was structurally
 * incapable of observing a violation. Changing the route to forward the whole
 * request body still passed. The spread is what makes the assertion real.
 */
vi.mock("@/app/(hub)/finances/data", () => ({
  setTransactionReviewed: (...args: unknown[]) => setTransactionReviewed(...args),
}));

const { POST } = await import("../finances/review/route");

function post(body: unknown, raw?: string) {
  return POST(
    new NextRequest("https://atlas.test/api/finances/review", {
      method: "POST",
      body: raw ?? JSON.stringify(body),
      headers: { "content-type": "application/json" },
    })
  );
}

beforeEach(() => {
  setTransactionReviewed.mockReset();
  setTransactionReviewed.mockResolvedValue(true);
});

describe("what gets through", () => {
  it("accepts a positive integer id and a real boolean", async () => {
    const res = await post({ id: 42, reviewed: true });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
    expect(setTransactionReviewed).toHaveBeenCalledWith(42, true);
  });

  it("accepts false — un-reviewing is a real action, not an absent one", async () => {
    await post({ id: 42, reviewed: false });
    expect(setTransactionReviewed).toHaveBeenCalledWith(42, false);
  });
});

describe("what does not", () => {
  it("rejects a numeric STRING id rather than coercing it", async () => {
    // Number("42") is 42 and Number("42abc") is NaN. Coercing means the
    // second one reaches the database as NaN with a 200 on the way back.
    const res = await post({ id: "42", reviewed: true });
    expect(res.status).toBe(400);
    expect(setTransactionReviewed).not.toHaveBeenCalled();
  });

  it('rejects the string "false", which Boolean() turns into true', async () => {
    // The exact bug: Boolean("false") === true, so a coercing handler writes
    // the OPPOSITE of what was asked and reports success.
    const res = await post({ id: 42, reviewed: "false" });
    expect(res.status).toBe(400);
    expect(setTransactionReviewed).not.toHaveBeenCalled();
  });

  it("rejects a fractional, zero, negative or missing id", async () => {
    for (const id of [1.5, 0, -3, null, undefined]) {
      const res = await post({ id, reviewed: true });
      expect(res.status, `id=${String(id)}`).toBe(400);
    }
    expect(setTransactionReviewed).not.toHaveBeenCalled();
  });

  it("rejects a missing reviewed flag rather than defaulting it", async () => {
    expect((await post({ id: 42 })).status).toBe(400);
    expect(setTransactionReviewed).not.toHaveBeenCalled();
  });

  it("rejects a malformed body without throwing", async () => {
    const res = await post(undefined, "{not json");
    expect(res.status).toBe(400);
    expect(setTransactionReviewed).not.toHaveBeenCalled();
  });

  it("rejects extra fields by ignoring them — no amount can be written here", async () => {
    await post({ id: 42, reviewed: true, amountCents: 999_999, category: "income" });
    expect(setTransactionReviewed).toHaveBeenCalledTimes(1);
    // The ARITY is the assertion. toHaveBeenCalledWith(42, true) passes even
    // when a third argument was forwarded, so on its own it proves nothing
    // about what else got through.
    const call = setTransactionReviewed.mock.calls[0];
    expect(call).toHaveLength(2);
    expect(call).toEqual([42, true]);
  });

  it("forwards nothing but id and reviewed, whatever the body carries", async () => {
    await post({
      id: 7,
      reviewed: false,
      amountCents: -1,
      postedAt: "1999-01-01",
      accountId: 99,
      category: "income",
      pending: true,
    });
    expect(setTransactionReviewed.mock.calls[0]).toEqual([7, false]);
  });
});

describe("what it says when the write does not happen", () => {
  it("404s a row that does not exist, instead of a cheerful 200", async () => {
    // A 200 here would show the Owner a value nothing was ever written for. The
    // client treats a non-2xx as the failure state and keeps their change
    // visible with a marker, which is the honest outcome.
    setTransactionReviewed.mockResolvedValue(false);
    const res = await post({ id: 999, reviewed: true });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ ok: false, error: "no such transaction" });
  });

  it("500s a database failure rather than leaking the error", async () => {
    setTransactionReviewed.mockRejectedValue(new Error("connection string: postgres://u:p@h/db"));
    const res = await post({ id: 1, reviewed: true });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ ok: false, error: "write failed" });
    // The message never reaches the client — a driver error can carry the
    // connection string, and this is a response body.
    expect(JSON.stringify(body)).not.toMatch(/postgres:\/\//);
  });
});
