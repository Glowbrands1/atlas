import { NextRequest, NextResponse } from "next/server";
import { isValidSession, timingSafeStringEqual } from "@/lib/auth";
import {
  ingestHoldings,
  parseHoldingsPayload,
} from "@/lib/holdings-ingest";

/**
 * POST /api/finances/holdings — take a brokerage snapshot in.
 *
 * s11. The Brokerage connector lives on Claude's side and cannot be reached
 * from Vercel, so the daily job runs there and posts a finished snapshot
 * here. This is the only write on the Finances page that touches money, and
 * it is built accordingly.
 *
 * ITS OWN SECRET, NOT CRON_SECRET. The obvious move was assertPrivileged(),
 * which accepts `Bearer CRON_SECRET`. That secret also opens /api/admin/git
 * — repo write, merge and delete — and the scheduled job's prompt has to
 * carry whatever key it uses in plain text. Handing a holdings importer the
 * key to the repository is a blast radius with no upside, so this route has
 * HOLDINGS_INGEST_SECRET and nothing else. Worst case if it leaks: someone
 * writes wrong holdings into Owner's own hub. No trades, no reads of
 * anything else, no code access.
 *
 * CHECKED TWICE. The edge proxy lets a correct bearer through, and this
 * route re-verifies it. That is the s06 lesson — the admin routes trusted
 * the proxy alone, so one regression there would have exposed all of them.
 *
 * A SESSION ALSO WORKS, so Owner can replay a snapshot by hand from a
 * signed-in browser without the secret being involved.
 */
export const maxDuration = 60;

function authorized(req: NextRequest): Promise<boolean> | boolean {
  const auth = req.headers.get("authorization");
  const secret = process.env.HOLDINGS_INGEST_SECRET;
  if (secret && auth && timingSafeStringEqual(auth, "Bearer " + secret)) return true;

  const cookie =
    req.cookies?.get?.("atlas_session")?.value ??
    (req.headers.get("cookie") ?? "").match(/(?:^|;\s*)atlas_session=([^;]+)/)?.[1];
  return isValidSession(cookie ? decodeURIComponent(cookie) : undefined);
}

export async function POST(req: NextRequest) {
  if (!(await authorized(req)))
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "malformed json" }, { status: 400 });
  }

  // Validation is separate from writing on purpose: a rejected payload must
  // not have written half of itself first.
  const parsed = parseHoldingsPayload(body);
  if (!parsed.ok)
    return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });

  try {
    const result = await ingestHoldings(parsed.value);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    // The real error goes to the server log; the caller gets the shape of it.
    console.error("finances/holdings: ingest failed", err);
    return NextResponse.json(
      { ok: false, error: "could not write the snapshot" },
      { status: 500 }
    );
  }
}
