import { NextRequest, NextResponse } from "next/server";
import { db, googleAccounts } from "@/db";
import { eq } from "drizzle-orm";
import { exchangeCode, whoAmI, syncGoogleAccount } from "@/lib/google";
import { labelFor } from "@/lib/accounts";

export const maxDuration = 120;

/**
 * GET /api/google/callback — OAuth redirect target. Exchanges the code,
 * stores the refresh token, kicks off a first calendar sync, then sends
 * the Owner back to Settings.
 */
export async function GET(req: NextRequest) {
  const url = req.nextUrl;
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookieState = req.cookies.get("atlas_oauth_state")?.value;
  const back = (q: string) =>
    NextResponse.redirect(new URL(`/settings?google=${q}`, url));

  if (!code) return back("denied");
  if (!state || !cookieState || state !== cookieState) return back("bad-state");

  try {
    const { refreshToken, accessToken, scopes } = await exchangeCode(code);
    const email = await whoAmI(accessToken);
    if (!email) return back("no-email");

    const [existing] = await db
      .select({ id: googleAccounts.id })
      .from(googleAccounts)
      .where(eq(googleAccounts.email, email))
      .limit(1);

    // Whole-address match against the configured work account. The kit did a
    // substring test for a placeholder address that no real account contains,
    // so every account was stored as "personal" — the work one included.
    // See lib/accounts.ts.
    const label = labelFor(email);
    if (existing) {
      await db
        .update(googleAccounts)
        .set({
          ...(refreshToken ? { refreshToken } : {}),
          scopes,
          status: "connected",
        })
        .where(eq(googleAccounts.id, existing.id));
    } else {
      if (!refreshToken) return back("no-refresh-token");
      await db
        .insert(googleAccounts)
        .values({ email, label, refreshToken, scopes });
    }

    // First sync right away so events appear immediately. Awaited —
    // fire-and-forget work is killed when a serverless response returns.
    await syncGoogleAccount(email).catch((e) =>
      console.error("initial google sync failed", e)
    );

    const res = back(`connected-${label}`);
    res.cookies.delete("atlas_oauth_state");
    return res;
  } catch (err) {
    console.error("google callback failed", err);
    return back("error");
  }
}
