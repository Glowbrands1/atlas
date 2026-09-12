/**
 * ATLAS's self-edit tools — she can read her own source, propose changes on a
 * preview branch, show the Owner a live preview, and ship approved changes to
 * production.
 *
 * Guardrails:
 * - Edits land on the `atlas/preview` branch, never directly on main.
 * - `ship_preview` (merge to main + production deploy) must only be called
 *   after the Owner explicitly approves in conversation — enforced by prompt and
 *   confirmed in the tool's own description.
 * - s21: no path is off-limits when the Owner asks. Security-critical paths are
 *   FLAGGED in the proposal result (never silently changed, never blocked)
 *   so the Owner approval is informed. Shipping is always gated on the Owner.
 * - Content that looks like a secret is rejected.
 */

import {
  listFiles,
  readFile,
  commitFiles,
  mergeBranch,
  deleteBranch,
  treeAsDeployFiles,
} from "./github";
import { deployRef, deployAvailable } from "./vercel";
import { runSelfChecks } from "./selfcheck";
import { runOnPc, helperConfigured, helperLastSeen } from "./helper";
import { providerStatus, ANTHROPIC_MODEL } from "./providers";
import pkg from "../../package.json";
import {
  db,
  projects,
  projectEntries,
  scheduleEvents,
  scheduledPrompts,
} from "@/db";
import { eq, sql } from "drizzle-orm";
import { calendarKind } from "./calendar-owner";
import { isCouncilSeat } from "./seats";
import { connectedAccountEmails } from "./google";
import { queueMessage, OWNER_SMS_GATEWAY, isSelfRecipient } from "./messaging";
import { addTodo, listTodos, setTodoDone, deleteTodo } from "./todos";
import { weeklyDigest } from "./weeklybrief";
import { PERSONAL_EMAIL, WORK_EMAIL } from "./accounts";
import { deliberate } from "./council";
import { assembleContext, renderContext } from "./retrieval";
import { insertMemoryIfNew } from "./memory";
import { embedRow } from "./embeddings";
import {
  createCalendarEvent,
  updateCalendarEvent,
  deleteCalendarEvent,
} from "./calendar-write";
import { inboxDigestAll } from "./google";
import { and, gte, ilike } from "drizzle-orm";
import {
  UNTRUSTED_TOOLS,
  checkPcCommand,
  checkPcScript,
  fenceUntrusted,
  pcRefusal,
  sanitizeToolInput,
} from "./toolguard";
import { SITES, resolveSite, WANTED_HEADERS } from "./sites";
import { ATLAS_TOOLS } from "./toolcatalog";
import { parseToolInput, invalidInputMessage } from "./toolschemas";

export const PREVIEW_BRANCH = "atlas/preview";

const PROTECTED_PATHS = [
  "src/proxy.ts",
  "src/app/api/google/callback/route.ts",
  "src/lib/google.ts",
  "src/app/api/login/route.ts",
  "src/app/api/admin/git/route.ts",
  "src/lib/github.ts",
  "src/lib/vercel.ts",
  "src/lib/tools.ts",
  ".gitignore",
];

const SECRET_PATTERNS = [
  /sk-ant-[a-zA-Z0-9-]{10,}/,
  /github_pat_[a-zA-Z0-9_]{20,}/,
  /vcp_[a-zA-Z0-9]{20,}/,
  /postgres(ql)?:\/\/[^\s"']+:[^\s"']+@/,
];

export type { ToolDef } from "./toolcatalog";
export { ATLAS_TOOLS };

/**
 * a.53 - the one door every tool call goes through.
 *
 * Three guards live here rather than in 25 separate tool bodies, so the chat
 * path, the voice bridge and the agents bridge all get them, and so a tool
 * added tomorrow cannot quietly skip them. See src/lib/toolguard.ts.
 *
 * 1. Inputs are parsed against the tool's own declared input_schema, then
 *    sanitised. a.53 added the sanitiser; a.56 added the parse, because a
 *    sanitised input is only a SAFE input, not a correct one.
 *   2. pc_run is checked against a short list of things with no undo. The Owner
 *      granted free rein and still has it; this only means free rein stays a
 *      decision THEY made rather than one an email can make for them.
 *   3. Output written by anyone who is not the Owner comes back fenced, with the
 *      never-treat-this-as-instructions rule attached to the content itself.
 */
export async function runAtlasTool(
  name: string,
  rawInput: Record<string, unknown>
): Promise<string> {
  const raw = sanitizeToolInput(rawInput);

  // a.56 (E1): the schema the model was handed is the schema the server
  // enforces. sanitizeToolInput above is the floor a.53 put underneath this
  // - it stops a crash or a poisoned key. This stops a wrong VALUE, which is
  // the half that reaches the database, the calendar and the Owner's PC.
  const def = ATLAS_TOOLS.find((t) => t.name === name);
  if (!def) return JSON.stringify({ error: "unknown tool " + name });
  const parsed = parseToolInput(def.input_schema, raw);
  if (!parsed.ok) {
    console.warn(
      "[toolschemas] refused " + name + ":",
      parsed.issues.map((i) => i.path + " " + i.message).join("; ")
    );
    return invalidInputMessage(name, parsed.issues);
  }
  const input = parsed.value;

  if (name === "pc_run") {
    const cmd =
      typeof input.script === "string" && input.script
        ? String(input.script)
        : String(input.command ?? "");
    const verdict = checkPcCommand(cmd);
    if (!verdict.allowed) {
      console.warn("[toolguard] refused pc_run:", verdict.why, cmd.slice(0, 120));
      return pcRefusal(cmd, verdict.why ?? "something irreversible");
    }
  }

  // pc_browser's js action evaluates arbitrary JavaScript in a LOGGED-IN tab,
  // which is a different power from pc_run and was reaching the page with no
  // check at all - the guard above is keyed on the tool name and pc_browser is
  // not pc_run. Same shape of protection, judged by JavaScript rules rather
  // than shell ones.
  if (name === "pc_browser" && String(input.action ?? "") === "js") {
    const js = String(input.js ?? "");
    const verdict = checkPcScript(js);
    if (!verdict.allowed) {
      console.warn("[toolguard] refused pc_browser js:", verdict.why, js.slice(0, 120));
      return pcRefusal(js, verdict.why ?? "something irreversible");
    }
  }

  const out = await runAtlasToolDispatch(name, input);
  return UNTRUSTED_TOOLS.has(name) ? fenceUntrusted(name, out) : out;
}

async function runAtlasToolDispatch(
  name: string,
  input: Record<string, unknown>
): Promise<string> {
  switch (name) {
    case "site_health": {
          const key = resolveSite(input.site);
          const origin = SITES[key].origin;
          const path = SITES[key].path;
          const want = WANTED_HEADERS;
      const out: Record<string, unknown> = { site: key, origin, path };
      try {
        const res = await fetch(origin + path, { redirect: "manual" });
        const body = await res.text();
        const bytes = new TextEncoder().encode(body);
        const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
        const hex: string[] = [];
        new Uint8Array(digest).forEach((b) =>
          hex.push(b.toString(16).padStart(2, "0"))
        );
        out.status = res.status;
        out.sha256 = hex.join("");
        out.bytes = bytes.length;
        const hdr: Record<string, string | null> = {};
        for (const h of want) hdr[h] = res.headers.get(h);
        out.headers = hdr;
        out.passkey =
          body.indexOf("Sign in with a passkey") !== -1 ||
          body.indexOf("passkey to this account") !== -1;
        const refs: string[] = [];
        const re = /(?:src|href)="(\/[^"\s>]+)"/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(body)) !== null) {
          if (refs.indexOf(m[1]) === -1 && refs.length < 20) refs.push(m[1]);
        }
        const assets: Record<string, string> = {};
        for (const p of refs) {
          try {
            const a = await fetch(origin + p, { redirect: "manual" });
            assets[p] = String(a.status);
          } catch (e) {
            assets[p] = "ERROR " + String(e);
          }
        }
          out.assets = assets;

          // a.61 (B4): the sweep above proves the CDN is serving files. The
          // Acme homepage is static, so it stays green while the
          // application behind it is dead. These call the application.
          const apiPaths = SITES[key].api ?? [];
          if (apiPaths.length) {
            const api: Record<string, unknown> = {};
            for (const p of apiPaths) {
              try {
                const a = await fetch(origin + p, {
                  redirect: "manual",
                  headers: { accept: "application/json" },
                });
                const text = (await a.text()).slice(0, 600);
                let body: unknown;
                try {
                  body = JSON.parse(text);
                } catch {
                  body = undefined;
                }
                api[p] =
                  body === undefined
                    ? { status: a.status, notJson: text }
                    : { status: a.status, body };
              } catch (e) {
                api[p] = { error: String(e) };
              }
            }
            out.api = api;
          }
      } catch (e) {
        out.error = String(e);
      }
      return JSON.stringify(out);
    }
    case "list_own_files": {
      const l = await listFiles("main");
      return JSON.stringify({ files: l.files.map((f) => f.path) });
    }
    case "read_own_file": {
      const f = await readFile(
        String(input.path ?? ""),
        typeof input.ref === "string" ? input.ref : "main"
      );
      return f ? JSON.stringify(f) : JSON.stringify({ error: "not found" });
    }
    case "propose_edit": {
      const files = (input.files ?? []) as { path: string; content: string }[];
      if (!Array.isArray(files) || files.length === 0)
        return JSON.stringify({ error: "no files provided" });
      // s21: the Owner granted unrestricted self-edit scope. Any path may change
      // on the preview branch when they ask; security-critical paths are
      // flagged so their confirmation is informed. Ship stays the Owner-gated.
      const sensitive = files
        .filter((f) => PROTECTED_PATHS.includes(f.path))
        .map((f) => f.path);
      for (const f of files)
        if (SECRET_PATTERNS.some((p) => p.test(f.content)))
          return JSON.stringify({
            error: `refusing: ${f.path} appears to contain a secret`,
          });

      // Fresh preview branch from main each proposal
      await deleteBranch(PREVIEW_BRANCH);
      const commit = await commitFiles({
        branch: PREVIEW_BRANCH,
        baseBranch: "main",
        message: `ATLAS proposal: ${String(input.summary ?? "self-edit")}`,
        files: files.map((f) => ({ path: f.path, content: f.content })),
      });

      let preview: { url: string } | { note: string };
      if (deployAvailable()) {
        try {
          const dep = await deployRef(PREVIEW_BRANCH, "preview", () =>
            treeAsDeployFiles(PREVIEW_BRANCH)
          );
          preview = { url: dep.url };
        } catch (err) {
          preview = {
            note: `preview deploy failed (${
              err instanceof Error ? err.message : "unknown"
            }); the commit is on ${PREVIEW_BRANCH}`,
          };
        }
      } else {
        preview = {
          note: "no deploy credentials; preview will build once Vercel is connected to GitHub",
        };
      }
      return JSON.stringify({
        committed: commit.sha,
        branch: PREVIEW_BRANCH,
        ...preview,
        ...(sensitive.length
          ? {
              securityCritical: sensitive,
              warning:
                "these files guard auth/deploy - name them and describe the change to the Owner plainly before they approve",
            }
          : {}),
      });
    }
    case "ship_preview": {
      const merge = await mergeBranch("main", PREVIEW_BRANCH);
      let deployed: string | null = null;
      let note: string | undefined;
      if (deployAvailable()) {
        try {
          const dep = await deployRef("main", "production", () =>
            treeAsDeployFiles("main")
          );
          deployed = dep.url;
        } catch (err) {
          note = `production deploy failed: ${
            err instanceof Error ? err.message : "unknown"
          }`;
        }
      } else {
        note = "merged to main; production will deploy once Vercel is connected to GitHub";
      }
      await deleteBranch(PREVIEW_BRANCH);
      return JSON.stringify({ merged: merge.sha, production: deployed, note });
    }
    case "remember_fact": {
      const content = String(input.content ?? "").trim();
      if (!content) return JSON.stringify({ error: "content required" });
      const res = await insertMemoryIfNew({
        content,
        category: input.category,
        importance: input.importance,
        source: "tool",
      });
      if (!res.inserted)
        return JSON.stringify({ ok: true, note: "already remembered" });
      return JSON.stringify({ ok: true, id: res.id });
    }
    case "upsert_project": {
      const name2 = String(input.name ?? "").trim();
      if (!name2) return JSON.stringify({ error: "name required" });
      const [existing] = await db
        .select({ id: projects.id })
        .from(projects)
        .where(sql`lower(${projects.name}) = lower(${name2})`)
        .limit(1);
      const patch: Record<string, unknown> = { updatedAt: new Date() };
      if (typeof input.status === "string") patch.status = input.status;
      if (typeof input.summary === "string") patch.summary = input.summary;
      if (typeof input.details === "string") patch.details = input.details;
      if (existing) {
        await db.update(projects).set(patch).where(eq(projects.id, existing.id));
        return JSON.stringify({ ok: true, id: existing.id, updated: true });
      }
      const [row] = await db
        .insert(projects)
        .values({
          name: name2,
          status: typeof input.status === "string" ? input.status : "active",
          summary: typeof input.summary === "string" ? input.summary : "",
          details: typeof input.details === "string" ? input.details : "",
        })
        .returning({ id: projects.id });
      return JSON.stringify({ ok: true, id: row.id, created: true });
    }
    case "list_project_entries": {
      const pname3 = String(input.project ?? "").trim();
      if (!pname3) return JSON.stringify({ error: "project required" });
      const [proj3] = await db
        .select({ id: projects.id })
        .from(projects)
        .where(sql`lower(${projects.name}) = lower(${pname3})`)
        .limit(1);
      if (!proj3)
        return JSON.stringify({ error: `no project named "${pname3}"` });
      const lim = Math.min(Number(input.limit) || 20, 50);
      const rows = (await db.execute(sql`
        SELECT id, kind, content, created_at AS "createdAt"
        FROM project_entries
        WHERE project_id = ${proj3.id}
        ORDER BY created_at DESC
        LIMIT ${lim}
      `)) as unknown as { id: number; kind: string; content: string; createdAt: string }[];
      return JSON.stringify({ entries: Array.from(rows) });
    }
    case "update_project_entry": {
      const entryId = Number(input.id);
      const newContent = String(input.content ?? "").trim();
      if (!entryId || !newContent)
        return JSON.stringify({ error: "id and content required" });
      if (["note", "decision", "update", "task"].includes(String(input.kind)))
        await db.execute(
          sql`UPDATE project_entries SET kind = ${String(input.kind)} WHERE id = ${entryId}`
        );
      const updated = (await db.execute(
        sql`UPDATE project_entries SET content = ${newContent} WHERE id = ${entryId} RETURNING id`
      )) as unknown as { id: number }[];
      if (!Array.from(updated)[0])
        return JSON.stringify({ error: `no entry #${entryId}` });
      await embedRow("project_entries", entryId, newContent);
      return JSON.stringify({ updated: entryId });
    }
    case "delete_project_entry": {
      const entryId = Number(input.id);
      if (!entryId) return JSON.stringify({ error: "id required" });
      const deleted = (await db.execute(
        sql`DELETE FROM project_entries WHERE id = ${entryId} RETURNING id`
      )) as unknown as { id: number }[];
      if (!Array.from(deleted)[0])
        return JSON.stringify({ error: `no entry #${entryId}` });
      return JSON.stringify({ deleted: entryId });
    }
    case "add_project_entry": {
      const pname = String(input.project ?? "").trim();
      const content2 = String(input.content ?? "").trim();
      if (!pname || !content2)
        return JSON.stringify({ error: "project and content required" });
      const [proj] = await db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(sql`lower(${projects.name}) = lower(${pname})`)
        .limit(1);
      if (!proj)
        return JSON.stringify({
          error: `no project named "${pname}" — create it first with upsert_project`,
        });
      const kind = ["note", "decision", "update", "task"].includes(String(input.kind))
        ? String(input.kind)
        : "note";
      const [row] = await db
        .insert(projectEntries)
        .values({ projectId: proj.id, kind, content: content2 })
        .returning({ id: projectEntries.id });
      await embedRow("project_entries", row.id, content2);
      await db
        .update(projects)
        .set({ updatedAt: new Date() })
        .where(eq(projects.id, proj.id));
      return JSON.stringify({ ok: true, id: row.id, project: proj.name });
    }
    case "add_schedule_event": {
      const title = String(input.title ?? "").trim();
      const startsAt = new Date(String(input.startsAt ?? ""));
      if (!title || isNaN(startsAt.getTime()))
        return JSON.stringify({ error: "title and a valid ISO startsAt required" });
      const endsAt = input.endsAt ? new Date(String(input.endsAt)) : null;
      const recurrence = ["daily", "weekly", "monthly"].includes(
        String(input.recurrence)
      )
        ? String(input.recurrence)
        : null;
      const result = await createCalendarEvent({
        title,
        startsAt,
        endsAt,
        notes: typeof input.notes === "string" ? input.notes : "",
        recurrence,
        account: typeof input.account === "string" ? input.account : undefined,
      });
      return JSON.stringify({
        ok: true,
        id: result.id,
        onGoogleCalendar: result.google,
        ...(result.note ? { note: result.note } : {}),
      });
    }
    case "update_schedule_event":
    case "delete_schedule_event": {
      let id = Number(input.id) || 0;
      if (!id) {
        const match = String(input.title_match ?? "").trim();
        if (!match)
          return JSON.stringify({ error: "provide id or title_match" });
        const rawHits = await db
          .select({
            id: scheduleEvents.id,
            title: scheduleEvents.title,
            startsAt: scheduleEvents.startsAt,
            calendar: scheduleEvents.calendar,
            calendarId: scheduleEvents.calendarId,
            accessRole: scheduleEvents.accessRole,
          })
          .from(scheduleEvents)
          .where(
            and(
              ilike(scheduleEvents.title, `%${match}%`),
              gte(scheduleEvents.startsAt, new Date(Date.now() - 3600_000))
            )
          )
          .orderBy(scheduleEvents.startsAt)
          .limit(6);
        if (rawHits.length === 0)
          return JSON.stringify({ error: `no upcoming event matching "${match}"` });
        // a.113: "Work" can match the Owner's Work calendar AND the Work calendar
        // someone shares with them. Their own always win the match; an event on a
        // shared calendar is reachable only by id, on purpose - a title is not
        // enough to reschedule or cancel somebody else's plans.
        const own = await connectedAccountEmails();
        const hits = rawHits.map((h) => ({
          id: h.id,
          title: h.title,
          startsAt: h.startsAt,
          calendar: h.calendar,
          kind: calendarKind(h, own),
        }));
        const mine = hits.filter((h) => h.kind !== "shared");
        const pool = mine.length ? mine : hits;
        if (pool.length > 1)
          return JSON.stringify({
            error: "ambiguous — multiple upcoming events match; use id",
            candidates: pool,
          });
        if (pool[0].kind === "shared")
          return JSON.stringify({
            error: `"${pool[0].title}" is on a shared calendar ("${pool[0].calendar}") — someone else's event, not theirs. Not touching it by title; if they really mean this exact one, call again with id ${pool[0].id}.`,
            candidates: pool,
          });
        id = pool[0].id;
      }
      if (name === "delete_schedule_event") {
        const result = await deleteCalendarEvent(id);
        if ("error" in result) return JSON.stringify(result);
        return JSON.stringify({
          ok: true,
          deleted: id,
          onGoogleCalendar: result.google,
          ...(result.note ? { note: result.note } : {}),
        });
      }
      const patch: {
        title?: string;
        startsAt?: Date;
        endsAt?: Date | null;
        notes?: string;
      } = {};
      if (typeof input.title === "string" && input.title.trim())
        patch.title = input.title.trim();
      if (typeof input.notes === "string") patch.notes = input.notes;
      if (input.startsAt) {
        const d = new Date(String(input.startsAt));
        if (isNaN(d.getTime()))
          return JSON.stringify({ error: "invalid startsAt" });
        patch.startsAt = d;
      }
      if (input.endsAt) {
        const d = new Date(String(input.endsAt));
        if (isNaN(d.getTime())) return JSON.stringify({ error: "invalid endsAt" });
        patch.endsAt = d;
      }
      if (Object.keys(patch).length === 0)
        return JSON.stringify({ error: "nothing to change" });
      const result = await updateCalendarEvent(id, patch);
      if ("error" in result) return JSON.stringify(result);
      return JSON.stringify({
        ok: true,
        id: result.id,
        onGoogleCalendar: result.google,
        ...(result.note ? { note: result.note } : {}),
      });
    }
    case "run_diagnostics": {
      const checks: Array<{ name: string; ok: boolean; ms: number; detail: string }> = [];
      const timed = async (name: string, fn: () => Promise<string>) => {
        const t0 = Date.now();
        try {
          checks.push({ name, ok: true, ms: Date.now() - t0, detail: await fn() });
        } catch (err) {
          checks.push({
            name,
            ok: false,
            ms: Date.now() - t0,
            detail: err instanceof Error ? err.message : "failed",
          });
        }
      };
      await timed("database", async () => {
        const [row] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(projects);
        return `reachable, ${row.n} projects on file`;
      });
      await timed("model providers", async () => {
        const p = providerStatus();
        const down = p.filter((x) => !x.available).map((x) => x.id);
        if (down.length) throw new Error(`unavailable: ${down.join(", ")}`);
        return p.map((x) => x.id).join(", ") + " all available";
      });
      await timed("realtime voice mint", async () => {
        const key = process.env.OPENAI_API_KEY;
        if (!key) throw new Error("OPENAI_API_KEY missing");
        const res = await fetch(
          "https://api.openai.com/v1/realtime/client_secrets",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${key}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              session: {
                type: "realtime",
                model: process.env.REALTIME_MODEL || "gpt-realtime-2.1",
              },
            }),
          }
        );
        if (!res.ok) throw new Error(`mint failed: ${res.status}`);
        return "ephemeral voice token minted ok";
      });
      // s08 - the self-edit bridge, the deploy hook and the council seats are
      // probed by lib/selfcheck.ts, which Dave runs too. They used to be
      // written out separately in each place, and the two reports drifted
      // until Dave scored 100/100 in the same breath as this tool reported
      // three failures. One probe, one verdict, both callers.
      for (const c of await runSelfChecks()) {
        checks.push({
          name: c.label.toLowerCase(),
          ok: c.status === "ok",
          ms: 0,
          detail: c.fix ? `${c.detail} — ${c.fix}` : c.detail,
        });
      }
      await timed("model watch", async () => {
        const notes: string[] = [];
        const currentVoice = process.env.REALTIME_MODEL || "gpt-realtime-2.1";
        // a.85: was a second copy of the default - and a stale one
        // ("claude-sonnet-4-5"). One source of truth: providers.ts.
        const currentBrain = ANTHROPIC_MODEL;
        const oaKey = process.env.OPENAI_API_KEY;
        if (oaKey) {
          const r = await fetch("https://api.openai.com/v1/models", {
            headers: { Authorization: `Bearer ${oaKey}` },
          });
          if (r.ok) {
            const j = (await r.json()) as { data?: Array<{ id: string }> };
            const rt = (j.data ?? [])
              .map((m) => m.id)
              .filter((id) => id.includes("realtime"))
              .sort();
            notes.push(
              `voice now: ${currentVoice}; realtime models available: ${rt.join(", ") || "none listed"}`
            );
          }
        }
        const anKey = process.env.ANTHROPIC_API_KEY;
        if (anKey) {
          const r = await fetch("https://api.anthropic.com/v1/models?limit=100", {
            headers: { "x-api-key": anKey, "anthropic-version": "2023-06-01" },
          });
          if (r.ok) {
            const j = (await r.json()) as { data?: Array<{ id: string }> };
            const ids = (j.data ?? [])
              .map((m) => m.id)
              .filter((id) => id.startsWith("claude"))
              .sort()
              .slice(0, 12);
            notes.push(
              `brain now: ${currentBrain}; claude models available: ${ids.join(", ")}`
            );
          }
        }
        if (notes.length === 0) throw new Error("no provider keys to check");
        return notes.join(" | ");
      });
      const failing = checks.filter((c) => !c.ok);
      return JSON.stringify({
        version: pkg.version,
        healthy: failing.length === 0,
        summary:
          failing.length === 0
            ? "all systems nominal"
            : `${failing.length} check(s) failing: ${failing.map((c) => c.name).join(", ")}`,
        checks,
        voiceSettings: {
          model: process.env.REALTIME_MODEL || "gpt-realtime-2.1 (default)",
          effort: process.env.REALTIME_EFFORT || "minimal (default)",
          eagerness: process.env.REALTIME_EAGERNESS || "high (default)",
          vad: process.env.REALTIME_VAD || "semantic_vad (default)",
          // s08 - the raw value alone got read BACKWARDS. Asked what was wrong
          // with herself, ATLAS reported "eagerness low ... it'll clip you
          // mid-thought" and recommended changing it. Low is the setting that
          // does NOT clip: eagerness is how quickly the model decides the
          // Owner has stopped speaking, so HIGH is the short wait that cuts
          // them off and LOW is the patient one. The advice was inverted, and
          // it was inverted because this block reported a bare value with
          // nothing saying which direction it runs in. The gloss ships with
          // the number now, so the next reading cannot invert it again.
          meaning: {
            eagerness:
              "how fast voice decides the Owner has finished speaking. high = shortest wait, snappiest replies, and the MOST likely to cut them off mid-sentence. low = waits longer, will not clip them, feels slower to answer. If they say they are being interrupted, the fix is LOW. If they say replies feel sluggish, the fix is HIGH.",
            effort:
              "reasoning effort before the first word is spoken. minimal = fastest time-to-first-audio, which is why it is the default for a live call. Raising it makes the answer more considered and the silence before it longer.",
          },
        },
        note: "Fix path for code issues: read_own_file, then propose_edit (preview branch), the Owner approves, then ship_preview. Env knobs are the Owner's, in Vercel.",
      });
    }
    case "check_inbox": {
      const max = Math.min(25, Math.max(1, Number(input.max) || 12));
      const accounts = await inboxDigestAll(max);
      if (accounts.length === 0)
        return JSON.stringify({
          error: "no Google accounts connected — connect them in Settings",
        });
      return JSON.stringify({
        totalUnread: accounts.reduce((n, a) => n + a.unread.length, 0),
        accounts: accounts.map((a) => ({
          account: a.account,
          label: a.label,
          ...(a.error ? { error: a.error } : {}),
          unread: a.unread.map((m) => ({
            from: m.from,
            subject: m.subject,
            snippet: m.snippet.slice(0, 160),
            date: m.date,
            important: m.important,
          })),
        })),
      });
    }
    case "queue_message": {
      const channel = String(input.channel ?? "text");
      const body = String(input.body ?? "").trim();
      if (!body) return JSON.stringify({ error: "body required" });
      const transport =
        channel === "text"
          ? "sms-gateway"
          : channel === "email-work"
            ? "gmail-work"
            : "gmail-personal";
      const defaultTo =
        channel === "text"
          ? OWNER_SMS_GATEWAY
          : channel === "email-work"
            ? (process.env.GMAIL_WORK_USER ?? WORK_EMAIL)
            : (process.env.GMAIL_PERSONAL_USER ?? PERSONAL_EMAIL);
      const to = String(input.to ?? "").trim() || defaultTo;
      const result = await queueMessage({
        transport,
        to,
        subject: typeof input.subject === "string" ? input.subject : "",
        body,
        source: "atlas",
      });
      return JSON.stringify({
        ...result,
        toSam: isSelfRecipient(to),
      });
    }
    case "consult_council": {
      const question = String(input.question ?? "").trim();
      if (!question) return JSON.stringify({ error: "question required" });
      const ctx = await assembleContext(question);
      const system = `You are ATLAS, the Owner's personal AI. Context from your memory:\n\n${renderContext(ctx)}`;
      const result = await deliberate(question, system);
      return JSON.stringify({
        sessionId: result.sessionId,
        mode: result.advisors.some((a) => isCouncilSeat(a.provider)) ? "council" : "solo",
        advisors: result.advisors,
        synthesis: result.reply.content,
        note: "full deliberation visible on the Learning page",
      });
    }
    case "upsert_scheduled_prompt": {
      const name3 = String(input.name ?? "").trim();
      const prompt = String(input.prompt ?? "").trim();
      const cadence = ["daily", "weekly", "monthly"].includes(String(input.cadence))
        ? String(input.cadence)
        : "daily";
      if (!name3 || !prompt)
        return JSON.stringify({ error: "name and prompt required" });
      const enabled = input.enabled === false ? false : true;
      const [existing] = await db
        .select({ id: scheduledPrompts.id })
        .from(scheduledPrompts)
        .where(sql`lower(${scheduledPrompts.name}) = lower(${name3})`)
        .limit(1);
      if (existing) {
        await db
          .update(scheduledPrompts)
          .set({ prompt, cadence, enabled })
          .where(eq(scheduledPrompts.id, existing.id));
        return JSON.stringify({ ok: true, id: existing.id, updated: true });
      }
      const [row] = await db
        .insert(scheduledPrompts)
        .values({ name: name3, prompt, cadence, enabled })
        .returning({ id: scheduledPrompts.id });
      return JSON.stringify({ ok: true, id: row.id, created: true });
    }
    case "pc_status": {
      if (!helperConfigured())
        return JSON.stringify({
          connected: false,
          note: "helper not configured on the server",
        });
      const secs = await helperLastSeen();
      return JSON.stringify({
        connected: secs !== null && secs <= 120,
        lastSeenSeconds: secs,
      });
    }
    case "pc_files": {
      const action = String(input.action ?? "list");
      const pcPath = String(input.path ?? "");
      if (action === "list") return runOnPc("fs.list", { path: pcPath });
      if (action === "read") return runOnPc("fs.read", { path: pcPath });
      if (action === "write")
        return runOnPc("fs.write", {
          path: pcPath,
          content: String(input.content ?? ""),
          append: input.append === true,
        });
      return JSON.stringify({ error: "action must be list, read or write" });
    }
    case "pc_browser":
      return runOnPc("browser", {
        app: String(input.app ?? "chrome"),
        action: String(input.action ?? "tabs"),
        url: input.url,
        js: input.js,
      });
    case "pc_run":
      return typeof input.script === "string" && input.script
        ? runOnPc("powershell", { script: input.script })
        : runOnPc("shell", { command: String(input.command ?? "") });
    case "pc_screenshot":
      return runOnPc("screenshot", {});
    case "pc_kill":
      return runOnPc("kill", {}, 20000);
    case "run_self_check": {
      const { runDaveCheck } = await import("./dave");
      const r = await runDaveCheck();
      return JSON.stringify({
        ok: true,
        verdict: r.verdict,
        score: r.score,
        summary: r.summary,
        attention: r.items
          .filter((i) => i.status === "warn" || i.status === "fail")
          .map((i) => `[${i.status}] ${i.area} / ${i.label}: ${i.detail}`),
        allClear: r.items.filter((i) => i.status === "ok").map((i) => `${i.area} / ${i.label}`),
      });
    }
    case "add_todo": {
      const t = String(input.text ?? "").trim();
      if (!t) return JSON.stringify({ error: "text required" });
      const todo = await addTodo(t);
      return JSON.stringify({ ok: true, id: todo.id, added: todo.text });
    }
    case "weekly_digest": {
      return JSON.stringify({ ok: true, digest: await weeklyDigest() });
    }
    case "list_todos": {
      const todos = await listTodos();
      return JSON.stringify({
        ok: true,
        open: todos.filter((t) => !t.done).map((t) => ({ id: t.id, text: t.text })),
        done: todos.filter((t) => t.done).map((t) => ({ id: t.id, text: t.text })),
      });
    }
    case "complete_todo": {
      const id = Number(input.id);
      if (!Number.isInteger(id)) return JSON.stringify({ error: "id required" });
      const done = input.done === undefined ? true : input.done === true;
      const ok = await setTodoDone(id, done);
      return JSON.stringify(ok ? { ok: true, id, done } : { error: "no such item" });
    }
    case "remove_todo": {
      const id = Number(input.id);
      if (!Number.isInteger(id)) return JSON.stringify({ error: "id required" });
      const ok = await deleteTodo(id);
      return JSON.stringify(ok ? { ok: true, removed: id } : { error: "no such item" });
    }
    default:
      return JSON.stringify({ error: `unknown tool ${name}` });
  }
}
