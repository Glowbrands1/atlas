import { NextRequest, NextResponse } from "next/server";
import { db, outbox } from "@/db";
import { eq } from "drizzle-orm";
import { deliverOutboxRow } from "@/lib/messaging";

export const maxDuration = 60;

/** PATCH { action: "approve" | "cancel" | "retry" } on one outbox message. */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: idStr } = await params;
  const id = Number(idStr);
  if (!Number.isInteger(id))
    return NextResponse.json({ error: "bad id" }, { status: 400 });

  const body = await req.json().catch(() => ({}));
  const action = String(body.action ?? "");

  const [row] = await db.select().from(outbox).where(eq(outbox.id, id)).limit(1);
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });

  if (action === "cancel") {
    if (row.status === "sent")
      return NextResponse.json({ error: "already sent" }, { status: 409 });
    await db
      .update(outbox)
      .set({ status: "canceled" })
      .where(eq(outbox.id, id));
    return NextResponse.json({ id, status: "canceled" });
  }

  if (action === "approve" || action === "retry") {
    if (row.status === "sent")
      return NextResponse.json({ error: "already sent" }, { status: 409 });
    await db
      .update(outbox)
      .set({ status: "approved", approvedAt: row.approvedAt ?? new Date() })
      .where(eq(outbox.id, id));
    const result = await deliverOutboxRow(id);
    return NextResponse.json(result);
  }

  return NextResponse.json({ error: "unknown action" }, { status: 400 });
}
