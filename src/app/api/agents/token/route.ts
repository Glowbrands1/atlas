import { NextResponse } from "next/server";
import { paidRateLimit } from "@/lib/paidguard";

export const maxDuration = 30;

/**
 * POST /api/agents/token - fetch a signed WebSocket URL for the ElevenLabs
 * Agents bake-off track (private agent). Cookie-gated by the proxy like
 * every session route; the ElevenLabs key never reaches the client.
 * 503 when the track is not configured - the client treats that exactly
 * like an rt failure and voice mode exits cleanly.
 */
/**
 * GET /api/agents/token - quota probe only, mints nothing (a.19).
 * Settings uses this to show whether the ElevenLabs track is actually
 * usable right now, so the Owner can pick an engine on fact rather than on
 * discovering mid-sentence that the credits are gone.
 */
export async function GET() {
  const key = process.env.ELEVENLABS_API_KEY;
  const agentId = process.env.ELEVENLABS_AGENT_ID;
  if (!key || !agentId)
    return NextResponse.json({ configured: false, ok: false });
  try {
    const sub = await fetch("https://api.elevenlabs.io/v1/user/subscription", {
      headers: { "xi-api-key": key },
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    if (!sub.ok)
      return NextResponse.json({
        configured: true,
        ok: false,
        error: "subscription " + sub.status,
      });
    const s = (await sub.json()) as {
      character_count?: number;
      character_limit?: number;
      tier?: string;
      next_character_count_reset_unix?: number;
    };
    const used = Number(s.character_count ?? 0);
    const limit = Number(s.character_limit ?? 0);
    return NextResponse.json({
      configured: true,
      ok: limit > 0 ? used < limit - 400 : true,
      tier: s.tier ?? null,
      used,
      limit,
      remaining: Math.max(0, limit - used),
      resetsAt: s.next_character_count_reset_unix
        ? new Date(s.next_character_count_reset_unix * 1000).toISOString()
        : null,
    });
  } catch (err) {
    return NextResponse.json({
      configured: true,
      ok: false,
      error: err instanceof Error ? err.message : "probe failed",
    });
  }
}

export async function POST(req: Request) {
  const limited = paidRateLimit(req.headers);
  if (limited) return limited;
  const key = process.env.ELEVENLABS_API_KEY;
  const agentId = process.env.ELEVENLABS_AGENT_ID;
  if (!key || !agentId)
    return NextResponse.json(
      { error: "agents voice not configured" },
      { status: 503 }
    );
  // a.18: never mint a doomed session. When the ElevenLabs character quota
  // is gone they accept the connection, play the greeting, then kill the
  // call mid-turn (close code 1002) - from the Owner's chair that is
  // indistinguishable from ATLAS ignoring them, and it is exactly how it
  // presented on 8/17 (9,908/10,000 used). Check first and tell the client
  // to fall back to the realtime engine instead of talking to a corpse.
  try {
    const sub = await fetch("https://api.elevenlabs.io/v1/user/subscription", {
      headers: { "xi-api-key": key },
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    if (sub.ok) {
      const s = (await sub.json()) as {
        character_count?: number;
        character_limit?: number;
        next_character_count_reset_unix?: number;
      };
      const used = Number(s.character_count ?? 0);
      const limit = Number(s.character_limit ?? 0);
      // A single spoken turn costs a few hundred characters; inside that
      // margin the call would die partway through, which is worse than
      // never starting it.
      if (limit > 0 && used >= limit - 400)
        return NextResponse.json(
          {
            error: "elevenlabs quota exhausted",
            reason: "quota",
            fallback: "rt",
            used,
            limit,
            resetsAt: s.next_character_count_reset_unix
              ? new Date(s.next_character_count_reset_unix * 1000).toISOString()
              : null,
          },
          { status: 402 }
        );
    }
  } catch {
    // The quota check is advisory - if it fails, still try to mint.
  }
  try {
    const r = await fetch(
      "https://api.elevenlabs.io/v1/convai/conversation/get-signed-url?agent_id=" +
        encodeURIComponent(agentId),
      { headers: { "xi-api-key": key }, cache: "no-store" }
    );
    if (!r.ok) {
      const detail = (await r.text()).slice(0, 200);
      return NextResponse.json(
        { error: "signed-url failed: " + r.status + " " + detail },
        { status: 502 }
      );
    }
    const data = (await r.json()) as { signed_url?: string };
    return NextResponse.json({ url: data.signed_url });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "signed-url crashed" },
      { status: 502 }
    );
  }
}
