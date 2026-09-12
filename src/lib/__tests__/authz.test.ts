import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { assertPrivileged } from "../authz";
import { mintSessionToken, sessionSecret } from "../auth";

/**
 * s06 - the in-route backstop for /api/admin/*. It must admit exactly what the
 * edge proxy admits (a valid session cookie, or the CRON_SECRET bearer) and
 * refuse everything else with a clean 401 - never a throw, which would be a
 * 500 the caller cannot tell from a real outage.
 */
const mk = (headers: Record<string, string> = {}) =>
  new Request("https://x/api/admin/git", {
    method: "POST",
    headers,
  }) as unknown as import("next/server").NextRequest;

describe("assertPrivileged", () => {
  const saved = process.env.CRON_SECRET;
  beforeEach(() => {
    process.env.CRON_SECRET = "s3cr3t-cron";
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved;
  });

  it("refuses a caller with no credential", async () => {
    const res = await assertPrivileged(mk());
    expect(res).not.toBeNull();
    expect(res!.status).toBe(401);
  });

  it("refuses a wrong bearer secret", async () => {
    const res = await assertPrivileged(mk({ authorization: "Bearer nope" }));
    expect(res!.status).toBe(401);
  });

  it("refuses a forged session cookie", async () => {
    const res = await assertPrivileged(mk({ cookie: "atlas_session=not-a-real-token" }));
    expect(res!.status).toBe(401);
  });

  it("admits the correct CRON_SECRET bearer", async () => {
    const res = await assertPrivileged(mk({ authorization: "Bearer s3cr3t-cron" }));
    expect(res).toBeNull();
  });

  it("admits a validly minted session cookie", async () => {
    const token = await mintSessionToken(sessionSecret());
    const res = await assertPrivileged(mk({ cookie: "atlas_session=" + token }));
    expect(res).toBeNull();
  });

  it("does not throw on a plain Request that has no cookie jar", async () => {
    // NextRequest.cookies is absent on a plain Request (tests, some runtimes).
    // The helper must fall back to the header, not crash.
    await expect(assertPrivileged(mk())).resolves.not.toBeUndefined();
  });
});
