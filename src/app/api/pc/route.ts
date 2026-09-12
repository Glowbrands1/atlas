import { NextResponse } from "next/server";
import { helperConfigured, helperLastSeen } from "@/lib/helper";

export const maxDuration = 15;

/**
 * a.32 - honest PC helper status.
 *
 * The Device panel used to state, in hardcoded prose, that the helper "has
 * never been installed". That sentence could not be true or false - there was
 * nothing behind it - and it stayed on screen after the daemon was running.
 * The heartbeat it needed already existed: claimNext() has written
 * atlas_helper_beats on every poll since s22. It simply had no way out of the
 * server. This is that way out, and nothing more - no secrets, no command
 * queue, no daemon auth. It answers one question: has she heard from the PC.
 */
export async function GET() {
  if (!helperConfigured())
    return NextResponse.json({ configured: false, lastSeenSecs: null });
  try {
    return NextResponse.json({
      configured: true,
      lastSeenSecs: await helperLastSeen(),
    });
  } catch (err) {
    console.error("pc status failed", err);
    return NextResponse.json({
      configured: true,
      lastSeenSecs: null,
      error: "unavailable",
    });
  }
}
