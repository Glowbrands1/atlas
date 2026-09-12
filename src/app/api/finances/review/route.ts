import { NextRequest, NextResponse } from "next/server";
import { setTransactionReviewed } from "@/app/(hub)/finances/data";

/**
 * POST /api/finances/review  { id: number, reviewed: boolean } -> { ok }
 *
 * The ONLY write /finances has, and it is one boolean on one row.
 *
 * That narrowness is the design. A finances page whose API can change an
 * amount, a date or a category is a page whose totals cannot be trusted
 * afterwards — not because someone will abuse it, but because a bug in a
 * generic "update transaction" endpoint silently rewrites money, and no
 * total on any later screen will say so. Reviewed is a flag about whether
 * the Owner has LOOKED at a row. It changes no arithmetic anywhere.
 *
 * Both fields are type-checked rather than coerced. `Number(body.id)` would
 * turn "3abc" into NaN and `Boolean(body.reviewed)` would turn the string
 * "false" into true — which is the wrong value written to the database with
 * a 200 on the way back.
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "malformed json" }, { status: 400 });
  }

  const { id, reviewed } = (body ?? {}) as { id?: unknown; reviewed?: unknown };

  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ ok: false, error: "id must be a positive integer" }, { status: 400 });
  }
  if (typeof reviewed !== "boolean") {
    return NextResponse.json({ ok: false, error: "reviewed must be a boolean" }, { status: 400 });
  }

  try {
    const updated = await setTransactionReviewed(id, reviewed);
    // A row that does not exist is a 404, not a silent 200. The client
    // treats a non-2xx as the failure state and keeps the Owner's change visible
    // with a marker, which is the honest outcome — a 200 here would show a
    // value nothing was ever written for.
    if (!updated) {
      return NextResponse.json({ ok: false, error: "no such transaction" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false, error: "write failed" }, { status: 500 });
  }
}
