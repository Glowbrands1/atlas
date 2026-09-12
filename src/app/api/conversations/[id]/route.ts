import { NextRequest, NextResponse } from "next/server";
import { db, conversations, messages } from "@/db";
import { eq } from "drizzle-orm";

/** GET → full message history for one conversation. */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const convId = Number(id);
  if (!convId) return NextResponse.json({ error: "bad id" }, { status: 400 });

  const rows = await db
    .select({
      id: messages.id,
      role: messages.role,
      content: messages.content,
      provider: messages.provider,
      createdAt: messages.createdAt,
      meta: messages.meta,
    })
    .from(messages)
    .where(eq(messages.conversationId, convId))
    .orderBy(messages.createdAt)
    .limit(200);

  return NextResponse.json({ messages: rows });
}

/** DELETE → permanently remove one conversation and its messages. */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const convId = Number(id);
  if (!convId) return NextResponse.json({ error: "bad id" }, { status: 400 });

  // messages cascade via FK; delete the conversation row itself
  const deleted = await db
    .delete(conversations)
    .where(eq(conversations.id, convId))
    .returning({ id: conversations.id });
  if (deleted.length === 0)
    return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ ok: true, id: convId });
}
