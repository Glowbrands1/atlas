import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * a.58, item E3. /api/helper is the second of the three routes the gates
 * skip, and the one with the widest blast radius: whatever comes back from
 * it is executed as a shell command on the Owner's PC.
 *
 * @/lib/helper is mocked because it talks to the database. The route's own
 * job - authenticate, parse, dispatch, never leak - is what is under test.
 */

const claimNext = vi.fn();
const submitResult = vi.fn();

vi.mock("@/lib/helper", () => ({
  claimNext: () => claimNext(),
  submitResult: (id: string, ok: boolean, result: unknown) => submitResult(id, ok, result),
}));

const { POST } = await import("../helper/route");

const SECRET = "helper-secret";
let saved: string | undefined;

beforeEach(() => {
  saved = process.env.HELPER_SECRET;
  process.env.HELPER_SECRET = SECRET;
  claimNext.mockReset();
  submitResult.mockReset();
  claimNext.mockResolvedValue(null);
  submitResult.mockResolvedValue(undefined);
});

afterEach(() => {
  if (saved === undefined) delete process.env.HELPER_SECRET;
  else process.env.HELPER_SECRET = saved;
});

function post(body: string, headers: Record<string, string> = {}) {
  return POST(
    new NextRequest("https://atlas.test/api/helper", {
      method: "POST",
      body,
      headers: { "content-type": "application/json", ...headers },
    })
  );
}

const authed = (body: unknown) =>
  post(JSON.stringify(body), { authorization: "Bearer " + SECRET });

describe("the door", () => {
  it("refuses with no authorization header", async () => {
    expect((await post(JSON.stringify({ op: "next" }))).status).toBe(401);
  });

  it("refuses the wrong secret", async () => {
    const res = await post(JSON.stringify({ op: "next" }), { authorization: "Bearer wrong" });
    expect(res.status).toBe(401);
  });

  it("refuses the right secret in the wrong shape", async () => {
    for (const h of [SECRET, "bearer " + SECRET, "Basic " + SECRET, "Bearer  " + SECRET])
      expect((await post(JSON.stringify({ op: "next" }), { authorization: h })).status, h).toBe(401);
  });

  /**
   * If HELPER_SECRET is unset the route must say so rather than compare
   * against undefined - "Bearer undefined" is a string a caller can send.
   */
  it("is closed, not open, when no secret is configured", async () => {
    delete process.env.HELPER_SECRET;
    expect((await post(JSON.stringify({ op: "next" }), { authorization: "Bearer undefined" })).status).toBe(503);
    expect((await post(JSON.stringify({ op: "next" }))).status).toBe(503);
  });

  /**
   * The ordering that matters: nothing may touch the queue before the
   * bearer is checked.
   */
  it("does not reach the queue before authenticating", async () => {
    await post(JSON.stringify({ op: "next" }));
    await post(JSON.stringify({ op: "result", id: "1", ok: true }), { authorization: "Bearer wrong" });
    expect(claimNext).not.toHaveBeenCalled();
    expect(submitResult).not.toHaveBeenCalled();
  });
});

describe("once inside", () => {
  it("hands over the next queued command", async () => {
    claimNext.mockResolvedValue({ id: "cmd-1", kind: "shell", command: "ls" });
    const res = await authed({ op: "next" });
    expect(res.status).toBe(200);
    expect((await res.json()).command.id).toBe("cmd-1");
  });

  it("returns an empty command rather than an error when the queue is idle", async () => {
    const res = await authed({ op: "next" });
    expect(res.status).toBe(200);
    expect((await res.json()).command).toBeNull();
  });

  it("records a result", async () => {
    const res = await authed({ op: "result", id: "cmd-1", ok: true, result: "hello" });
    expect(res.status).toBe(200);
    expect(submitResult).toHaveBeenCalledWith("cmd-1", true, "hello");
  });

  it("treats anything but a literal true as a failure", async () => {
    await authed({ op: "result", id: "cmd-2", ok: "true", result: "x" });
    expect(submitResult).toHaveBeenCalledWith("cmd-2", false, "x");
  });

  it("substitutes null for a missing result rather than undefined", async () => {
    await authed({ op: "result", id: "cmd-3", ok: true });
    expect(submitResult).toHaveBeenCalledWith("cmd-3", true, null);
  });

  it("rejects a result with no id", async () => {
    const res = await authed({ op: "result", ok: true });
    expect(res.status).toBe(400);
    expect(submitResult).not.toHaveBeenCalled();
  });

  it("rejects an unknown op", async () => {
    for (const op of ["delete", "", undefined])
      expect((await authed({ op })).status, String(op)).toBe(400);
  });

  it("rejects a body that is not JSON", async () => {
    const res = await post("{oops", { authorization: "Bearer " + SECRET });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("invalid JSON");
  });
});

describe("when the queue itself fails", () => {
  it("answers 500 with the message and no stack", async () => {
    claimNext.mockRejectedValue(new Error("connection terminated"));
    const res = await authed({ op: "next" });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("connection terminated");
    expect(JSON.stringify(body)).not.toContain("at ");
  });

  it("does not leak the secret in any refusal", async () => {
    const bodies = [
      await (await post(JSON.stringify({ op: "next" }))).text(),
      await (await post("{oops", { authorization: "Bearer " + SECRET })).text(),
      await (await authed({ op: "nope" })).text(),
    ];
    for (const b of bodies) expect(b).not.toContain(SECRET);
  });
});
