import { NextRequest, NextResponse } from "next/server";
import { db, councilSessions, councilTurns } from "@/db";
import { desc, eq, inArray } from "drizzle-orm";
import { deliberate } from "@/lib/council";
import { assembleContext, renderContext } from "@/lib/retrieval";
import { providerStatus } from "@/lib/providers";
import { summarise } from "@/lib/councilrecord";

export const maxDuration = 300;

/** GET → recent council sessions with their turns. POST { question } → deliberate now. */
export async function GET() {
  const sessions = await db
    .select()
    .from(councilSessions)
    .orderBy(desc(councilSessions.createdAt))
    .limit(20);

  const ids = sessions.map((s) => s.id);
  const turns = ids.length
    ? await db
        .select()
        .from(councilTurns)
        .where(inArray(councilTurns.sessionId, ids))
        .orderBy(councilTurns.id)
    : [];

  return NextResponse.json({
    // a.64 (E10): a round killed mid-flight leaves advisor turns and no
    // synthesis, and nothing told them apart from a finished one - sessions
    // 31 and 32 are exactly that. The function is killed from outside so it
    // cannot write its own headstone; this is the first honest place to
    // notice. `da` alongside it makes the trial countable from one call
    // instead of by eye.
    sessions: sessions.map((s) => {
      const mine = turns.filter((t) => t.sessionId === s.id);
      return { ...s, turns: mine, ...summarise(mine) };
    }),
    providers: providerStatus(),
  });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const question = typeof body?.question === "string" ? body.question.trim() : "";
  if (!question)
    return NextResponse.json({ error: "question required" }, { status: 400 });

  const ctx = await assembleContext(question);
  const system = `You are ATLAS, the Owner's personal AI. Context from your memory:\n\n${renderContext(ctx)}`;

  const result = await deliberate(question, system);
  const sessionId = result.sessionId;
  const turns = sessionId
    ? await db
        .select()
        .from(councilTurns)
        .where(eq(councilTurns.sessionId, sessionId))
        .orderBy(councilTurns.id)
    : [];

  return NextResponse.json({
    sessionId,
    reply: result.reply,
    advisors: result.advisors,
    turns,
  });
}
