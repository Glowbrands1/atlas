import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { googleConfigured, oauthUrl } from "@/lib/google";

/**
 * GET /api/google/auth?hint=<email> — start the Google OAuth consent flow.
 * Protected by the session cookie (proxy), so only the Owner can initiate.
 */
export async function GET(req: NextRequest) {
  if (!googleConfigured())
    return NextResponse.json(
      { error: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not configured" },
      { status: 500 }
    );
  const hint = req.nextUrl.searchParams.get("hint") ?? undefined;
  const state = randomBytes(16).toString("hex");
  const res = NextResponse.redirect(oauthUrl(state, hint));
  res.cookies.set("atlas_oauth_state", state, {
    httpOnly: true,
    sameSite: "lax",
    secure: true,
    maxAge: 600,
    path: "/",
  });
  return res;
}
