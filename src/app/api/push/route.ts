import { NextRequest, NextResponse } from "next/server";
import {
  ensurePushSchema,
  pushConfigured,
  pushAll,
  saveSubscription,
  removeSubscription,
  subscriptionCount,
} from "@/lib/push";

export async function GET() {
  await ensurePushSchema();
  return NextResponse.json({
    configured: pushConfigured(),
    publicKey: process.env.VAPID_PUBLIC_KEY ?? null,
    subscriptions: await subscriptionCount().catch(() => 0),
  });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object")
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  if (!(await ensurePushSchema()))
    return NextResponse.json({ error: "push schema unavailable" }, { status: 503 });

  if (body.test === true) {
    if (!pushConfigured())
      return NextResponse.json({ error: "push not configured" }, { status: 503 });
    const r = await pushAll(
      "ATLAS",
      "Push notifications are live — I can reach you here now.",
      "/"
    );
    return NextResponse.json(r);
  }

  // Session-gated custom push (proxy.ts protects /api/push). Lets ATLAS — or a
  // maintenance task — send the Owner a real message to their phone, not just the
  // fixed test line. { notify: { title?, body, url? } }.
  if (body.notify && typeof body.notify === "object") {
    if (!pushConfigured())
      return NextResponse.json({ error: "push not configured" }, { status: 503 });
    const n = body.notify as { title?: unknown; body?: unknown; url?: unknown };
    const text = typeof n.body === "string" ? n.body.trim().slice(0, 300) : "";
    if (!text) return NextResponse.json({ error: "notify.body required" }, { status: 400 });
    const title = typeof n.title === "string" && n.title.trim() ? n.title.trim().slice(0, 80) : "ATLAS";
    const url = typeof n.url === "string" && n.url.startsWith("/") ? n.url : "/";
    return NextResponse.json(await pushAll(title, text, url));
  }

  const sub = body.subscription;
  if (
    !sub ||
    typeof sub.endpoint !== "string" ||
    !sub.keys ||
    typeof sub.keys.p256dh !== "string" ||
    typeof sub.keys.auth !== "string"
  )
    return NextResponse.json({ error: "bad subscription" }, { status: 400 });
  await saveSubscription(sub, req.headers.get("user-agent") ?? undefined);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body.endpoint !== "string")
    return NextResponse.json({ error: "endpoint required" }, { status: 400 });
  await ensurePushSchema();
  await removeSubscription(body.endpoint);
  return NextResponse.json({ ok: true });
}
