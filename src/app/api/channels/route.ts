import { NextResponse } from "next/server";
import { db, channels } from "@/db";
import { channelHealthAsync } from "@/lib/messaging";

/** Channels + live credential status for the Messages page. */
export async function GET() {
  const rows = await db.select().from(channels).orderBy(channels.id);
  const withHealth = await Promise.all(
    rows.map(async (c) => ({
      ...c,
      health: await channelHealthAsync(c.transport),
    }))
  );
  return NextResponse.json({ channels: withHealth });
}
