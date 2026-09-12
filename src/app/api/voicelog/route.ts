import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { sql } from "drizzle-orm";

/**
 * Voice debug log. The Owner's iPhone has no console, so the voice UI posts
 * timing/error events here and they can be read back with GET.
 *
 * a.22 - the log is DURABLE now. It used to be an in-memory ring buffer per
 * serverless instance, which meant a GET landed on one instance and reported
 * the absence of events that had plainly happened on another. That cost most
 * of an evening in s24, and it cost the 8/18 dead-line diagnosis outright:
 * by the time anyone looked, the only witness had been recycled. Events go
 * to Postgres; the ring buffer stays as a same-instance fast path.
 */

interface VoiceEvent {
  at: string;
  t?: number;
  stage?: string;
  detail?: string;
}

const g = globalThis as unknown as { __voicelog?: VoiceEvent[] };

/**
 * a.19 - durable voice metrics: session summaries land in Postgres where
 * they can be compared honestly across engines, which is the whole point of
 * the ElevenLabs vs built-in bake-off.
 * Tables are created lazily; no migration to run.
 */
let ready = false;
async function ensureTable(): Promise<void> {
  if (ready) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS voice_sessions (
      id text PRIMARY KEY,
      engine text NOT NULL,
      build text,
      turns int NOT NULL DEFAULT 0,
      ttfa_p50 int,
      ttfa_p95 int,
      brevity int,
      unprompted int NOT NULL DEFAULT 0,
      sanctioned int NOT NULL DEFAULT 0,
      brain_calls int NOT NULL DEFAULT 0,
      seconds int,
      ended_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS voice_events (
      id bigserial PRIMARY KEY,
      stage text NOT NULL,
      detail text,
      t int,
      at timestamptz NOT NULL DEFAULT now()
    )
  `);
  // a.30 - voice conversations live in the same tables as typed chat.
  // Same lazy-migration convention as the two tables above: nothing to run
  // by hand, and safe to execute on every cold start.
  await db.execute(sql`
    ALTER TABLE conversations
      ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'text'
  `);
  await db.execute(sql`
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS engine text
  `);
  await db.execute(sql`
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS external_id text
  `);
  // Maps a client-side voice session to its conversation row. A separate
  // table rather than a fourth column on conversations, so external_id
  // stays what it says it is: ElevenLabs id for the call, not ours.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS voice_conversations (
      session_id text PRIMARY KEY,
      conversation_id integer NOT NULL
        REFERENCES conversations(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  ready = true;
}

interface MetricsBody {
  engine?: unknown;
  build?: unknown;
  turns?: unknown;
  ttfaP50?: unknown;
  ttfaP95?: unknown;
  brevity?: unknown;
  unprompted?: unknown;
  sanctioned?: unknown;
  brainCalls?: unknown;
  seconds?: unknown;
}

const int = (v: unknown): number | null =>
  typeof v === "number" && isFinite(v) ? Math.round(v) : null;

async function recordMetrics(m: MetricsBody): Promise<void> {
  await ensureTable();
  const engine = m.engine === "el" ? "el" : "rt";
  const id =
    "vs_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  await db.execute(sql`
    INSERT INTO voice_sessions
      (id, engine, build, turns, ttfa_p50, ttfa_p95, brevity,
       unprompted, sanctioned, brain_calls, seconds)
    VALUES (
      ${id}, ${engine}, ${typeof m.build === "string" ? m.build.slice(0, 40) : null},
      ${int(m.turns) ?? 0}, ${int(m.ttfaP50)}, ${int(m.ttfaP95)}, ${int(m.brevity)},
      ${int(m.unprompted) ?? 0}, ${int(m.sanctioned) ?? 0},
      ${int(m.brainCalls) ?? 0}, ${int(m.seconds)}
    )
  `);
}

interface TurnBody {
  sessionId?: unknown;
  engine?: unknown;
  externalId?: unknown;
  turns?: unknown;
  /** a.30 backfill: the call start, so history keeps its real order. */
  startedAt?: unknown;
  /** a.30 backfill: do nothing if this session was already imported. */
  once?: unknown;
}

const clean = (v: unknown, max: number): string =>
  typeof v === "string" ? v.trim().slice(0, max) : "";

interface TurnResult {
  ok: boolean;
  stored: number;
  conversationId: number | null;
  skipped?: boolean;
}

/**
 * a.30 - find-or-create the conversation row for a voice session, then
 * append its turns. The first user turn seeds the title exactly the way a
 * typed chat does, so /conversations reads identically whether the Owner spoke
 * or typed. Raw SQL rather than drizzle here to match the rest of this
 * route, which predates the columns and creates its own tables lazily.
 */
async function recordTurns(b: TurnBody): Promise<TurnResult> {
  await ensureTable();
  const sessionId = clean(b.sessionId, 64);
  if (!sessionId) return { ok: false, stored: 0, conversationId: null };
  const engine = b.engine === "el" ? "el" : "rt";
  const externalId = clean(b.externalId, 120) || null;
  const provider = engine === "el" ? "elevenlabs" : "realtime";
  const turns = (Array.isArray(b.turns) ? b.turns : [])
    .map((t) => {
      const o = t as { role?: unknown; text?: unknown; at?: unknown };
      return {
        role: o.role === "user" ? "user" : "assistant",
        text: clean(o.text, 8000),
        at: clean(o.at, 40) || null,
      };
    })
    .filter((t) => t.text.length > 0);
  // a.30 - carry the real call time. Without this the 30 recovered
  // ElevenLabs conversations all land in the history rail stamped "now",
  // in the wrong order, above everything the Owner actually typed today.
  const startedAt = clean(b.startedAt, 40) || turns[0]?.at || null;
  const lastAt = turns.length ? turns[turns.length - 1].at : null;

  const found = (await db.execute(sql`
    SELECT conversation_id FROM voice_conversations
    WHERE session_id = ${sessionId}
  `)) as unknown as Array<Record<string, unknown>>;
  const hit = Array.from(found)[0];
  let convId = hit ? Number(hit.conversation_id) : null;
  // a.30 - the backfill sets once:true, so re-running the ElevenLabs import
  // is a no-op instead of appending a second copy of every historic call.
  if (convId !== null && b.once === true) {
    return { ok: true, stored: 0, conversationId: convId, skipped: true };
  }
  // a.30 - the same call can be reached two ways: captured live while it
  // happens, and imported later by the ElevenLabs backfill under a
  // different session key. Without this, re-running the import would file
  // every live-captured call a second time. Match on the ElevenLabs id,
  // the one identifier both paths agree on.
  if (convId === null && b.once === true && externalId) {
    const prior = (await db.execute(sql`
      SELECT id FROM conversations
      WHERE kind = 'voice' AND external_id = ${externalId}
      LIMIT 1
    `)) as unknown as Array<Record<string, unknown>>;
    const seen = Array.from(prior)[0];
    if (seen) {
      const id = Number(seen.id);
      await db.execute(sql`
        INSERT INTO voice_conversations (session_id, conversation_id)
        VALUES (${sessionId}, ${id})
        ON CONFLICT (session_id) DO NOTHING
      `);
      return { ok: true, stored: 0, conversationId: id, skipped: true };
    }
  }

  if (convId === null) {
    if (!turns.length) return { ok: true, stored: 0, conversationId: null };
    const first = turns.find((t) => t.role === "user") ?? turns[0];
    const title =
      first.text.length > 60 ? first.text.slice(0, 60) + "..." : first.text;
    const made = (await db.execute(sql`
      INSERT INTO conversations (title, kind, engine, external_id,
                                 created_at, updated_at)
      VALUES (${title}, 'voice', ${engine}, ${externalId},
              coalesce(${startedAt}::timestamptz, now()),
              coalesce(${lastAt}::timestamptz, now()))
      RETURNING id
    `)) as unknown as Array<Record<string, unknown>>;
    const row = Array.from(made)[0];
    if (!row) return { ok: false, stored: 0, conversationId: null };
    convId = Number(row.id);
    await db.execute(sql`
      INSERT INTO voice_conversations (session_id, conversation_id)
      VALUES (${sessionId}, ${convId})
      ON CONFLICT (session_id) DO NOTHING
    `);
  } else if (externalId) {
    // The ElevenLabs id can arrive after the row exists - a cold resume or
    // a reconnect. Fill it in once; never overwrite it.
    await db.execute(sql`
      UPDATE conversations SET external_id = ${externalId}
      WHERE id = ${convId} AND external_id IS NULL
    `);
  }

  for (const t of turns) {
    await db.execute(sql`
      INSERT INTO messages (conversation_id, role, content, provider, created_at)
      VALUES (${convId}, ${t.role}, ${t.text}, ${provider},
              coalesce(${t.at}::timestamptz, now()))
    `);
  }
  if (turns.length) {
    await db.execute(sql`
      UPDATE conversations
      SET updated_at = greatest(updated_at, coalesce(${lastAt}::timestamptz, now()))
      WHERE id = ${convId}
    `);
  }
  return { ok: true, stored: turns.length, conversationId: convId };
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  // Structured session summary (a.19) rather than a log line.
  if ((body as { metrics?: unknown }).metrics) {
    try {
      await recordMetrics((body as { metrics: MetricsBody }).metrics);
      return NextResponse.json({ ok: true, recorded: true });
    } catch (err) {
      // Metrics are for the Owner's benefit; never fail a voice session over them.
      console.error("voice metrics insert failed", err);
      return NextResponse.json({ ok: false, recorded: false });
    }
  }
  // a.30 - spoken turns. Batched by the client (~5s, plus a sendBeacon on
  // pagehide), find-or-create one conversation per voice session, append.
  // Kept on this route rather than a new one because it already owns the
  // voice-session concept and the client already talks to it.
  if ((body as { op?: unknown }).op === "turn") {
    try {
      return NextResponse.json(await recordTurns(body as TurnBody));
    } catch (err) {
      // A lost transcript must never take the call down with it.
      console.error("voice turn insert failed", err);
      return NextResponse.json({ ok: false, stored: 0 });
    }
  }
  const { t, stage, detail } = body as Record<string, unknown>;
  const ev: VoiceEvent = {
    at: new Date().toISOString(),
    t: typeof t === "number" ? t : undefined,
    stage: typeof stage === "string" ? stage.slice(0, 80) : undefined,
    detail: typeof detail === "string" ? detail.slice(0, 200) : undefined,
  };
  const log = (g.__voicelog = g.__voicelog ?? []);
  log.push(ev);
  if (log.length > 500) log.splice(0, log.length - 500);
  // Hottest path in the app (many posts per voice turn). Only echo to the
  // Vercel logs when explicitly debugging, so normal use doesn't spam logs
  // with per-turn payloads.
  if (process.env.VOICELOG_DEBUG === "1") console.log("[voicelog]", JSON.stringify(ev));
  // a.22 - and to a table that outlives this lambda.
  if (ev.stage) {
    try {
      await ensureTable();
      await db.execute(sql`
        INSERT INTO voice_events (stage, detail, t)
        VALUES (${ev.stage}, ${ev.detail ?? null}, ${ev.t ?? null})
      `);
      // Cheap self-pruning: one delete per ~50 events, seven-day window.
      if (Math.random() < 0.02)
        await db.execute(
          sql`DELETE FROM voice_events WHERE at < now() - interval '7 days'`
        );
    } catch {
      // Logging must never be the reason a voice session fails.
    }
  }
  return NextResponse.json({ ok: true });
}

export async function GET(req: NextRequest) {
  // ?compare=1 - per-engine aggregates for the Settings bake-off card.
  if (req.nextUrl.searchParams.get("compare") === "1") {
    try {
      await ensureTable();
      const rows = (await db.execute(sql`
        SELECT engine,
               count(*)::int                          AS sessions,
               coalesce(sum(turns), 0)::int           AS turns,
               round(avg(nullif(ttfa_p50, 0)))::int   AS ttfa,
               round(avg(nullif(brevity, -1)))::int   AS brevity,
               coalesce(sum(unprompted), 0)::int      AS unprompted,
               coalesce(sum(brain_calls), 0)::int     AS brain_calls,
               max(ended_at)                          AS last_used
        FROM voice_sessions
        WHERE ended_at > now() - interval '30 days'
          AND turns > 0
        GROUP BY engine
      `)) as unknown as Array<Record<string, unknown>>;
      return NextResponse.json({ engines: Array.from(rows) });
    } catch (err) {
      return NextResponse.json({
        engines: [],
        error: err instanceof Error ? err.message : "compare failed",
      });
    }
  }

  // ?sessions=1 - the raw session rows behind the aggregates.
  if (req.nextUrl.searchParams.get("sessions") === "1") {
    try {
      await ensureTable();
      const rows = (await db.execute(sql`
        SELECT id, engine, build, turns, ttfa_p50, ttfa_p95, brevity,
               brain_calls, seconds, ended_at
        FROM voice_sessions
        ORDER BY ended_at DESC
        LIMIT 40
      `)) as unknown as Array<Record<string, unknown>>;
      return NextResponse.json({ sessions: Array.from(rows) });
    } catch (err) {
      return NextResponse.json({
        sessions: [],
        error: err instanceof Error ? err.message : "sessions failed",
      });
    }
  }

  // a.22 - default read is the durable table, oldest-first so it reads like
  // a transcript. The per-instance buffer is only a fallback now.
  try {
    await ensureTable();
    const rows = (await db.execute(sql`
      SELECT stage, detail, t, at
      FROM (
        SELECT stage, detail, t, at FROM voice_events
        ORDER BY id DESC LIMIT 300
      ) recent
      ORDER BY at ASC
    `)) as unknown as Array<Record<string, unknown>>;
    return NextResponse.json({ events: Array.from(rows), durable: true });
  } catch {
    return NextResponse.json({
      events: (g.__voicelog ?? []).slice(-250),
      durable: false,
    });
  }
}
