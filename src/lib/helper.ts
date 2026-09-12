import { db } from "@/db";
import { sql } from "drizzle-orm";

/**
 * ATLAS ⇄ PC helper bridge (s22, a.16).
 *
 * ATLAS cannot reach the Owner's computer directly — instead a tiny daemon runs on
 * their PC and LONG-POLLS this server for work. ATLAS enqueues a command here
 * (file op, PowerShell, browser drive, shell, screenshot); the daemon
 * pulls it, runs it locally with the Owner's own permissions, and posts the
 * result back. No inbound ports on the PC — the daemon only ever makes
 * OUTBOUND https requests, authed with HELPER_SECRET.
 *
 * Durable queue = one Postgres table (created lazily; no migration needed).
 * Every command is auditable: status + result live in the row, and the
 * daemon also appends to ~/.atlas-helper/audit.log on the Owner's side.
 *
 * Gating: the Owner chose FREE REIN — ATLAS acts immediately, no per-command
 * confirm. The safety rails that remain are hygiene, not brakes: the
 * daemon honours a local OFF kill-file, fs ops are limited to folders the Owner
 * granted in the daemon config, and pc_kill lets ATLAS stand the daemon
 * down on request.
 *
 * (env note: HELPER_SECRET added in Vercel s22 — this line exists to carry
 * the redeploy that picks it up.)
 */

export type HelperKind =
  | "fs.list"
  | "fs.read"
  | "fs.write"
  | "powershell"
  | "browser"
  | "shell"
  | "screenshot"
  | "kill";

let ready = false;
async function ensureTable(): Promise<void> {
  if (ready) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS atlas_helper_commands (
      id text PRIMARY KEY,
      kind text NOT NULL,
      args text NOT NULL DEFAULT '{}',
      status text NOT NULL DEFAULT 'queued',
      result text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS atlas_helper_beats (
      id int PRIMARY KEY DEFAULT 1,
      seen_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  ready = true;
}

function newId(): string {
  return (
    "cmd_" +
    Date.now().toString(36) +
    Math.random().toString(36).slice(2, 10)
  );
}

export function helperConfigured(): boolean {
  return Boolean(process.env.HELPER_SECRET);
}

/** Record that the daemon just checked in (liveness for pc_status). */
async function beat(): Promise<void> {
  await ensureTable();
  await db.execute(sql`
    INSERT INTO atlas_helper_beats (id, seen_at) VALUES (1, now())
    ON CONFLICT (id) DO UPDATE SET seen_at = now()
  `);
}

/** Seconds since the daemon last polled, or null if never. */
export async function helperLastSeen(): Promise<number | null> {
  await ensureTable();
  const rows = (await db.execute(sql`
    SELECT extract(epoch from (now() - seen_at)) AS secs
    FROM atlas_helper_beats WHERE id = 1
  `)) as unknown as Array<{ secs: number | string }>;
  if (!rows.length) return null;
  return Math.round(Number(rows[0].secs));
}

/** Daemon: claim the oldest queued command (marks it running). */
export async function claimNext(): Promise<{
  id: string;
  kind: string;
  args: unknown;
} | null> {
  await beat();
  const rows = (await db.execute(sql`
    UPDATE atlas_helper_commands
    SET status = 'running', updated_at = now()
    WHERE id = (
      SELECT id FROM atlas_helper_commands
      WHERE status = 'queued'
      ORDER BY created_at ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, kind, args
  `)) as unknown as Array<{ id: string; kind: string; args: string }>;
  if (!rows.length) return null;
  const r = rows[0];
  let args: unknown = {};
  try {
    args = JSON.parse(r.args);
  } catch {
    args = {};
  }
  return { id: r.id, kind: r.kind, args };
}

/** Daemon: post a command's result. */
export async function submitResult(
  id: string,
  ok: boolean,
  result: unknown
): Promise<void> {
  await ensureTable();
  const payload = JSON.stringify({ ok, result });
  await db.execute(sql`
    UPDATE atlas_helper_commands
    SET status = ${ok ? "done" : "error"}, result = ${payload}, updated_at = now()
    WHERE id = ${id}
  `);
}

/**
 * ATLAS: enqueue a command and wait for the daemon to run it. Resolves with
 * the daemon's result, or a timeout note if the PC never answers (offline,
 * daemon quit, kill-file set). Runs inside the chat tool loop (maxDuration
 * 300), so a generous wait is safe.
 */
export async function runOnPc(
  kind: HelperKind,
  args: Record<string, unknown> = {},
  timeoutMs = 90000
): Promise<string> {
  if (!helperConfigured())
    return JSON.stringify({
      ok: false,
      error:
        "The PC helper is not configured on the server yet (HELPER_SECRET unset).",
    });
  await ensureTable();
  const last = await helperLastSeen();
  if (last === null || last > 120)
    return JSON.stringify({
      ok: false,
      error:
        "the Owner's PC helper is not currently connected" +
        (last === null ? " (never paired)." : ` (last seen ${last}s ago).`),
    });
  const id = newId();
  await db.execute(sql`
    INSERT INTO atlas_helper_commands (id, kind, args, status)
    VALUES (${id}, ${kind}, ${JSON.stringify(args)}, 'queued')
  `);
  const started = Date.now();
  // Poll the row until the daemon fills in a result.
  while (Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, 700));
    const rows = (await db.execute(sql`
      SELECT status, result FROM atlas_helper_commands WHERE id = ${id}
    `)) as unknown as Array<{ status: string; result: string | null }>;
    const row = rows[0];
    if (row && (row.status === "done" || row.status === "error")) {
      return row.result ?? JSON.stringify({ ok: row.status === "done" });
    }
  }
  return JSON.stringify({
    ok: false,
    error:
      "The PC took too long to answer — the command is still queued and may " +
      "yet run, or the helper is busy. Try again or check the daemon.",
  });
}
