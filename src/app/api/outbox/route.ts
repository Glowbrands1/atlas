import { NextRequest, NextResponse } from "next/server";
import { db, outbox } from "@/db";
import { desc } from "drizzle-orm";
import { queueMessage } from "@/lib/messaging";

export const maxDuration = 60;

/** GET → recent outbox (all statuses). POST → the Owner composes + sends directly. */
export async function GET() {
  const items = await db
    .select()
    .from(outbox)
    .orderBy(desc(outbox.createdAt))
    .limit(100);
  return NextResponse.json({ items });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body.to !== "string" || typeof body.body !== "string")
    return NextResponse.json({ error: "to and body required" }, { status: 400 });
  const transport =
    typeof body.transport === "string" ? body.transport : "gmail-personal";

  // the Owner composed it themselves — that IS the approval.
  const result = await queueMessage({
    transport,
    to: body.to,
    subject: typeof body.subject === "string" ? body.subject : "",
    body: body.body,
    source: "owner",
    preApproved: true,
  });
  return NextResponse.json(result);
}
