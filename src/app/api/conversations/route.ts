import { NextResponse } from "next/server";
import { db, conversations, messages } from "@/db";
import { desc, eq, sql } from "drizzle-orm";

/** GET → recent conversations for the chat history rail (temporary chats hidden). */
export async function GET() {
  const rows = await db
    .select({
      id: conversations.id,
      title: conversations.title,
      updatedAt: conversations.updatedAt,
      // a.30 - so the rail can mark a conversation that was spoken rather
      // than typed, and say which stack heard it.
      kind: conversations.kind,
      engine: conversations.engine,
      messageCount: sql<number>`count(${messages.id})::int`,
    })
    .from(conversations)
    .leftJoin(messages, eq(messages.conversationId, conversations.id))
    .where(eq(conversations.isTemporary, false))
    .groupBy(
      conversations.id,
      conversations.title,
      conversations.updatedAt,
      conversations.kind,
      conversations.engine
    )
    .orderBy(desc(conversations.updatedAt))
    .limit(40);

  return NextResponse.json({ conversations: rows });
}
