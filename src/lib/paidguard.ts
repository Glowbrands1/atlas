import { NextResponse } from "next/server";
import { paidLimiter } from "./ratelimit";
import { clientIp } from "./auth";

/**
 * One rate-limit gate for every endpoint that costs money (chat, transcribe,
 * tts, and the realtime/agents token mints). 30 requests/minute per IP is far
 * beyond real human use and a hard ceiling for a runaway loop or an abused
 * passcode. Returns a 429 response to return early, or null to proceed.
 *
 * First line of defence, not the whole thing — it's in-memory per serverless
 * instance; the real cost backstop is the vendor-side billing cap.
 */
export function paidRateLimit(headers: { get(name: string): string | null }): NextResponse | null {
  const ip = clientIp(headers);
  const now = Date.now();
  if (paidLimiter.blocked(ip, now))
    return NextResponse.json(
      { error: "Too many requests — give it a moment and try again." },
      { status: 429 }
    );
  paidLimiter.fail(ip, now);
  return null;
}
