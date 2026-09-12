import { NextRequest, NextResponse } from "next/server";
import {
  forgetDevice,
  listKnownDevices,
  recentSecurityEvents,
} from "@/lib/security-alerts";
import { assertPrivileged } from "@/lib/authz";

export const runtime = "nodejs";

/**
 * s06 - GET /api/security-events. The read side of the intrusion log.
 *
 * Session-gated by src/proxy.ts like every other /api route (no in-route
 * re-check needed here: it only reads, and the assertPrivileged backstop is
 * reserved for the write/act surface). Feeds the "Recent security events"
 * panel on Settings → Security so failed-login bursts and new sign-ins are
 * visible in the app, not only in a push the Owner may have dismissed.
 */
export async function GET(req: NextRequest) {
  const limitRaw = Number(new URL(req.url).searchParams.get("limit") ?? "50");
  const limit = Number.isFinite(limitRaw) ? limitRaw : 50;
  // a.117: the devices ATLAS recognises ship with the log. They are the reason
  // a sign-in did NOT alert, so reading one without the other tells half a story.
  const [events, devices] = await Promise.all([
    recentSecurityEvents(limit),
    listKnownDevices(),
  ]);
  return NextResponse.json({ events, devices });
}

/**
 * a.117 - POST { op: "forget", id? }. Stop recognising one device, or all of
 * them when no id is given.
 *
 * This one WRITES, so it takes the assertPrivileged backstop rather than
 * trusting the edge gate alone - the rule this route's GET half documents.
 *
 * Forgetting costs a notification, never access: the device cookie grants
 * nothing on its own, so the next sign-in from that browser alerts once and is
 * then recognised again. That is what makes this safe to press when unsure.
 */
export async function POST(req: NextRequest) {
  const denied = await assertPrivileged(req);
  if (denied) return denied;

  const body = (await req.json().catch(() => null)) as {
    op?: unknown;
    id?: unknown;
  } | null;
  if (!body || body.op !== "forget")
    return NextResponse.json({ error: "unknown op" }, { status: 400 });

  const id = typeof body.id === "string" && body.id.trim() ? body.id.trim() : undefined;
  const forgotten = await forgetDevice(id);
  return NextResponse.json({ ok: true, forgotten });
}
