import { NextResponse } from "next/server";
import { setBalance, spendSummary } from "@/lib/claudespend";

export const maxDuration = 30;

/**
 * a.79 - Claude spend for the Status page. Session-gated by proxy.ts.
 *
 *   GET                         -> 30 days of cost and tokens, the balance
 *                                  anchor and the refill projection
 *   POST {op:"balance", usd}    -> record the credit balance the Owner sees in
 *                                  the console right now
 */
export async function GET() {
  return NextResponse.json(await spendSummary());
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { op?: string; usd?: unknown };
  if (body.op !== "balance")
    return NextResponse.json({ error: "unknown op" }, { status: 400 });
  const usd = Number(body.usd);
  if (!Number.isFinite(usd) || usd < 0)
    return NextResponse.json({ error: "usd must be a non-negative number" }, { status: 400 });
  try {
    await setBalance(usd);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "could not save" },
      { status: 500 }
    );
  }
  return NextResponse.json(await spendSummary());
}
