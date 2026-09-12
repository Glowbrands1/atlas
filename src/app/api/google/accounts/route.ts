import { NextRequest, NextResponse } from "next/server";
import { db, googleAccounts } from "@/db";
import { eq } from "drizzle-orm";
import { googleConfigured, syncAllGoogleAccounts } from "@/lib/google";

export const maxDuration = 120;

/** GET → connected Google accounts (no tokens exposed). */
export async function GET() {
  const rows = await db
    .select({
      id: googleAccounts.id,
      email: googleAccounts.email,
      label: googleAccounts.label,
      status: googleAccounts.status,
      lastSyncedAt: googleAccounts.lastSyncedAt,
      lastEventCount: googleAccounts.lastEventCount,
      connectedAt: googleAccounts.connectedAt,
    })
    .from(googleAccounts)
    .orderBy(googleAccounts.id);
  return NextResponse.json({ configured: googleConfigured(), accounts: rows });
}

/** POST { action: "sync" } → re-sync all accounts now. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  if (body.action === "sync") {
    const results = await syncAllGoogleAccounts();
    return NextResponse.json({ results });
  }
  return NextResponse.json({ error: "unknown action" }, { status: 400 });
}

/** DELETE { id } → disconnect an account. */
export async function DELETE(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const id = Number(body.id);
  if (!Number.isInteger(id))
    return NextResponse.json({ error: "bad id" }, { status: 400 });
  await db.delete(googleAccounts).where(eq(googleAccounts.id, id));
  return NextResponse.json({ ok: true });
}
