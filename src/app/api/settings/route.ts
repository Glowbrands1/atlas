import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { sql } from "drizzle-orm";

export const maxDuration = 30;

/**
 * /api/settings - the small key/value store behind the Settings page
 * (v0.9 alpha.22, s26).
 *
 * Most of what Settings shows is pulled live. Some of it cannot be: Anthropic,
 * OpenAI and xAI do not expose a plan or a balance to an API key, so the only
 * honest options were to leave those cards blank or to let the Owner type the facts
 * in once. This is that. Live numbers stay live and are never overwritten by
 * anything typed here, and typed facts are labelled as typed.
 *
 * Deliberately NOT in the drizzle schema: no migration to run, and nothing
 * stored here is load-bearing enough to deserve one.
 *
 * GET             -> { values, updated }
 * PATCH { set }   -> merge keys
 * PATCH { unset } -> remove keys
 */

let ready = false;
async function ensureTable(): Promise<void> {
  if (ready) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS settings_kv (
      k text PRIMARY KEY,
      v jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  ready = true;
}

const KEY_OK = /^[a-z0-9_.-]{1,60}$/i;

export async function GET() {
  try {
    await ensureTable();
    const rows = (await db.execute(sql`SELECT k, v, updated_at FROM settings_kv`)) as unknown as Array<{
      k: string;
      v: unknown;
      updated_at: string;
    }>;
    const values: Record<string, unknown> = {};
    const updated: Record<string, string> = {};
    for (const r of Array.from(rows)) {
      values[r.k] = r.v;
      updated[r.k] = r.updated_at;
    }
    return NextResponse.json({ values, updated });
  } catch (err) {
    return NextResponse.json({
      values: {},
      updated: {},
      error: err instanceof Error ? err.message : "settings unavailable",
    });
  }
}

export async function PATCH(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as {
    set?: Record<string, unknown>;
    unset?: string[];
  } | null;
  if (!body) return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  try {
    await ensureTable();
    const wrote: string[] = [];
    for (const [k, v] of Object.entries(body.set ?? {})) {
      if (!KEY_OK.test(k))
        return NextResponse.json({ error: "bad key: " + k.slice(0, 40) }, { status: 400 });
      const json = JSON.stringify(v ?? null);
      if (json.length > 20000)
        return NextResponse.json({ error: "value too large: " + k }, { status: 400 });
      await db.execute(sql`
        INSERT INTO settings_kv (k, v, updated_at)
        VALUES (${k}, ${json}::jsonb, now())
        ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = now()
      `);
      wrote.push(k);
    }
    for (const k of body.unset ?? []) {
      if (!KEY_OK.test(k)) continue;
      await db.execute(sql`DELETE FROM settings_kv WHERE k = ${k}`);
    }
    return NextResponse.json({ ok: true, wrote });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "write failed" },
      { status: 500 }
    );
  }
}
