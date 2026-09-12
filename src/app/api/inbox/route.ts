import { NextRequest, NextResponse } from "next/server";
import { inboxDigestAll } from "@/lib/google";

export const maxDuration = 60;

/**
 * Inbox triage (v0.7) — unread mail across both connected Gmail accounts,
 * metadata + snippet only (gmail.readonly). Nothing is stored; every call
 * reads live so the digest is always current.
 */
export async function GET(req: NextRequest) {
  const max = Math.min(25, Math.max(1, Number(req.nextUrl.searchParams.get("max")) || 12));
  const accounts = await inboxDigestAll(max);
  return NextResponse.json({
    accounts,
    totalUnread: accounts.reduce((n, a) => n + a.unread.length, 0),
  });
}
