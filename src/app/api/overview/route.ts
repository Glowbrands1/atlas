import { NextResponse } from "next/server";
import {
  db,
  memories,
  projects,
  scheduleEvents,
  scheduledPrompts,
  conversations,
  messages,
} from "@/db";
import { and, desc, eq, gte, like, lte, sql } from "drizzle-orm";
import { calendarKind } from "@/lib/calendar-owner";
import { connectedAccountEmails } from "@/lib/google";

/** Everything the Today dashboard needs in one call. */
export async function GET() {
  const now = new Date();
  const in7d = new Date(now.getTime() + 7 * 86400_000);
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);

  const [events, projs, catCounts, prompts, briefConvs] = await Promise.all([
    db
      .select()
      .from(scheduleEvents)
      .where(and(gte(scheduleEvents.startsAt, dayStart), lte(scheduleEvents.startsAt, in7d)))
      .orderBy(scheduleEvents.startsAt)
      .limit(20),
    db
      .select({
        id: projects.id,
        name: projects.name,
        status: projects.status,
        summary: projects.summary,
        updatedAt: projects.updatedAt,
        entryCount: sql<number>`(select count(*)::int from project_entries pe where pe.project_id = ${projects.id})`,
      })
      .from(projects)
      .where(eq(projects.status, "active"))
      .orderBy(desc(projects.updatedAt))
      .limit(6),
    db
      .select({
        category: memories.category,
        n: sql<number>`count(*)::int`,
      })
      .from(memories)
      .where(eq(memories.active, true))
      .groupBy(memories.category)
      .orderBy(desc(sql`count(*)`)),
    db
      .select()
      .from(scheduledPrompts)
      .orderBy(desc(scheduledPrompts.enabled), scheduledPrompts.name)
      .limit(10),
    db
      .select({ id: conversations.id, title: conversations.title, updatedAt: conversations.updatedAt })
      .from(conversations)
      .where(like(conversations.title, "⏰%"))
      .orderBy(desc(conversations.updatedAt))
      .limit(1),
  ]);

  // a.113: whose calendar each event is on, so the Today page can mark the
  // ones someone shares with the Owner instead of listing them as theirs.
  const own = await connectedAccountEmails();
  const eventsOut = events.map((e) => ({ ...e, kind: calendarKind(e, own) }));

  // Latest scheduled-prompt output (e.g. this morning's brief)
  let brief: { title: string; content: string; at: Date } | null = null;
  if (briefConvs.length) {
    const [last] = await db
      .select({ content: messages.content, createdAt: messages.createdAt })
      .from(messages)
      .where(
        and(eq(messages.conversationId, briefConvs[0].id), eq(messages.role, "assistant"))
      )
      .orderBy(desc(messages.createdAt))
      .limit(1);
    if (last)
      brief = {
        title: briefConvs[0].title,
        content: last.content,
        at: last.createdAt,
      };
  }

  return NextResponse.json({
    now: now.toISOString(),
    events: eventsOut,
    projects: projs,
    memoryByCategory: catCounts,
    scheduledPrompts: prompts,
    brief,
  });
}
