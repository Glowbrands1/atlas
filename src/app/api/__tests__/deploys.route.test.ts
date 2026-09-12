import { describe, it, expect, beforeEach, afterEach } from "vitest";

/**
 * POST /api/admin/deploys — the deploy observatory.
 *
 * VERCEL_TOKEN is "expected", not "required" (env.ts): the feature is simply
 * OFF without it, like voice or the PC helper. It used to throw when the token
 * was absent, which the route turned into a 500 - so the Settings page logged a
 * failed-resource error on every load and any monitor watching the console saw
 * what looked like an outage. A missing token is a normal off-state, and this
 * pins that it answers 200 with a self-describing empty payload instead.
 */

// s06 - admin routes now re-verify authorization in-route (assertPrivileged),
// so a direct call must carry a credential the proxy would have admitted. The
// CRON_SECRET bearer is the server-to-server one and the simplest to supply.
const req = (body: unknown) =>
  new Request("https://x/api/admin/deploys", {
    method: "POST",
    headers: { authorization: "Bearer " + process.env.CRON_SECRET },
    body: JSON.stringify(body),
  }) as unknown as import("next/server").NextRequest;

describe("POST /api/admin/deploys when VERCEL_TOKEN is absent", () => {
  const saved = {
    tok: process.env.VERCEL_TOKEN,
    proj: process.env.VERCEL_PROJECT_ID,
    cron: process.env.CRON_SECRET,
  };

  beforeEach(() => {
    delete process.env.VERCEL_TOKEN;
    process.env.VERCEL_PROJECT_ID = "prj_test";
    process.env.CRON_SECRET = "test-cron-secret";
  });
  afterEach(() => {
    if (saved.tok === undefined) delete process.env.VERCEL_TOKEN;
    else process.env.VERCEL_TOKEN = saved.tok;
    if (saved.proj === undefined) delete process.env.VERCEL_PROJECT_ID;
    else process.env.VERCEL_PROJECT_ID = saved.proj;
    if (saved.cron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved.cron;
  });

  it("answers 200, not 500, and says it is unconfigured", async () => {
    const { POST } = await import("../admin/deploys/route");
    const res = await POST(req({ op: "list", limit: 1 }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.configured).toBe(false);
    expect(body.deployments).toEqual([]);
    // The Settings tile reads deployments?.[0] and shows "—" when empty, so an
    // empty array is exactly what keeps the page quiet.
    expect(Array.isArray(body.deployments)).toBe(true);
  });

  it("still returns 200-empty for a logs request, not a crash", async () => {
    const { POST } = await import("../admin/deploys/route");
    const res = await POST(req({ op: "logs", id: "dpl_x" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.configured).toBe(false);
  });
});
