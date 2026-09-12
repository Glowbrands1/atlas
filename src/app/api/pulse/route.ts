import { NextResponse } from "next/server";
import { db, conversations, messages, scheduledPrompts } from "@/db";
import { pushAll } from "@/lib/push";
import { atlasRespond } from "@/lib/atlas";
import { and, desc, eq, lt } from "drizzle-orm";
import { syncAllSources } from "@/lib/calendar-sync";
import { syncAllGoogleAccounts } from "@/lib/google";
import { drainApprovedOutbox, textOwner, transportReadyAsync } from "@/lib/messaging";
import { centralDateStr } from "@/lib/dates";
import { runWatch, watchDue } from "@/lib/watch";
import { ATLAS_ORIGIN } from "@/lib/sites";
import { claimNightly, projCheckDue, runProjectChecks, NIGHTLY_BUDGET_MS } from "@/lib/projcheck";
import { runRepairs } from "@/lib/projrepair";
import { isDue } from "@/lib/cadence";

export const maxDuration = 300;

/**
 * ATLAS's pulse — daily heartbeat (Vercel cron, 11:00 UTC ≈ 6:00 AM Central).
 * 1. Re-sync calendars: Google accounts (API) + saved ICS feeds
 * 2. Purge temporary conversations older than 24h
 * 3. Run due scheduled prompts, each in a fresh "⏰ {name} — {date}" conversation
 * 4. Drain approved-but-unsent outbox rows (creds may have arrived later)
 * 5. Text the Owner their morning brief (the carrier gateway) once sending works
 * 6. a.95: the weekly Watch collector, due-gated (Hobby has no weekly cron)
 * 7. a.106: the nightly project checks (build queue 5A), due-gated, run
 *    LAST inside whatever is left of this route's clock
 *
 * Due-ness lives in lib/cadence.ts (a.119): a cadence naming a weekday, like
 * the Sunday brief's "every Sunday", is due only on that Central weekday.
 */

export async function GET() {
  const now = new Date();

  // 1. Calendars first, so today's brief sees fresh events.
  const google = await syncAllGoogleAccounts();
  const calendar = await syncAllSources();

  // 2. Purge temporary conversations older than 24h (messages cascade).
  let purgedTemporary = 0;
  try {
    const purged = await db
      .delete(conversations)
      .where(
        and(
          eq(conversations.isTemporary, true),
          lt(conversations.updatedAt, new Date(now.getTime() - 86400_000))
        )
      )
      .returning({ id: conversations.id });
    purgedTemporary = purged.length;
  } catch (err) {
    console.error("pulse: temporary purge failed", err);
  }

  const prompts = await db
    .select()
    .from(scheduledPrompts)
    .where(eq(scheduledPrompts.enabled, true));

  const results: { name: string; ran: boolean; conversationId?: number; error?: string }[] =
    [];

  for (const p of prompts) {
    if (!isDue(p.cadence, p.lastRunAt, now)) {
      results.push({ name: p.name, ran: false });
      continue;
    }
    try {
      const [conv] = await db
        .insert(conversations)
        .values({ title: `⏰ ${p.name} — ${centralDateStr(now)}` })
        .returning({ id: conversations.id });

      // autonomous = true (last arg): this is a cron, not the Owner in the
      // chat, so the acting tools are held unless they have turned autopilot on.
      const { reply } = await atlasRespond(
        conv.id,
        p.prompt,
        undefined,
        false,
        false,
        false,
        undefined,
        "",
        true
      );

      // Nudge the Owner’s devices — a quiet no-op until VAPID keys exist.
      await pushAll(
        `ATLAS · ${p.name}`,
        (reply?.content ?? "Done — open ATLAS for the details.").slice(0, 160),
        "/"
      ).catch(() => {});

      await db
        .update(scheduledPrompts)
        .set({ lastRunAt: now })
        .where(eq(scheduledPrompts.id, p.id));

      results.push({ name: p.name, ran: true, conversationId: conv.id });
    } catch (err) {
      console.error(`pulse: prompt "${p.name}" failed`, err);
      results.push({
        name: p.name,
        ran: false,
        error: err instanceof Error ? err.message : "unknown",
      });
    }
  }

  // 4. Drain approved-but-unsent messages now that creds may exist.
  const drained = await drainApprovedOutbox();

  // 5. Text the Owner the morning brief once SMS sending works. Sending to the Owner
  // themselves is always allowed — that's notification, not outreach.
  let sms: { status: string; note: string } | null = null;
  const brief = results.find(
    (r) => r.ran && /morning/i.test(r.name) && r.conversationId
  );
  if (brief?.conversationId && (await transportReadyAsync("sms-gateway"))) {
    try {
      const [reply] = await db
        .select({ content: messages.content })
        .from(messages)
        .where(eq(messages.conversationId, brief.conversationId))
        .orderBy(desc(messages.createdAt))
        .limit(1);
      if (reply) {
        const text = reply.content
          .replace(/[#*_`>]/g, "")
          .replace(/\n{2,}/g, "\n")
          .trim()
          .slice(0, 420);
        const r = await textOwner(
          `ATLAS — morning brief:\n${text}\n\nFull brief: ${ATLAS_ORIGIN}/today`
        );
        sms = { status: r.status, note: r.note };
      }
    } catch (err) {
      console.error("pulse: morning SMS failed", err);
      sms = { status: "failed", note: err instanceof Error ? err.message : "unknown" };
    }
  }

  // 6. Watch (build queue 3A): once the last pass is older than a week,
  // collect the new design work. Its own deadline keeps it inside the route
  // cap; a crash here never fails the pulse.
  let watch: Record<string, unknown> | null = null;
  try {
    if (await watchDue()) {
      const r = await runWatch({ deadlineMs: 120_000 });
      watch = { added: r.added, described: r.described, sources: r.sources.length, errors: r.sources.filter((s) => s.status === "error").length, ms: r.ms };
    }
  } catch (err) {
    console.error("pulse: watch pass failed", err);
    watch = { skipped: "crashed" };
  }

  // 7. Projects (build queue 5A): nightly, each project's check headless,
  // results stored with severity and evidence. Runs LAST because everything
  // above it is the Owner-facing this morning; the check degrades gate by gate
  // when the clock is short, and a crash never fails the pulse. The 6 AM
  // slot is deliberate - the PC is likelier awake than at the 3 AM reflect,
  // and item 6B's daily note will want these rows fresh.
  let projects: Record<string, unknown> | null = null;
  try {
    if (await projCheckDue()) {
      const remaining = maxDuration * 1000 - (Date.now() - now.getTime());
      if (remaining < 60_000) {
        // a.112: not this pulse's problem any more - the beat's catch-up
        // claims the day and runs the pass with a full clock.
        projects = { skipped: "no time left this pulse (the beat catch-up will run it)" };
      } else if (!(await claimNightly(centralDateStr(now), "pulse"))) {
        projects = { skipped: "already claimed today (beat catch-up)" };
      } else {
        const r = await runProjectChecks({
          deadlineMs: Math.min(NIGHTLY_BUDGET_MS, remaining - 20_000),
        });
        projects = {
          ran: r.ran.map((p) => ({ project: p.project, status: p.status, findings: p.findings, ms: p.ms })),
          ms: r.ms,
          error: r.error ?? null,
        };
        // 5B (a.109): the repair policy runs on what the pass just stored -
        // reversible marker fixes now, everything else queued for the Owner -
        // inside whatever clock is left. A crash here never fails the pulse.
        const left = maxDuration * 1000 - (Date.now() - now.getTime());
        if (left > 45_000) {
          try {
            const rep = await runRepairs({ deadlineMs: left - 15_000 });
            projects.repairs = { applied: rep.applied, failed: rep.failed, queued: rep.queued, diagnosed: rep.diagnosed, ms: rep.ms };
          } catch (err) {
            console.error("pulse: project repairs failed", err);
            projects.repairs = { skipped: "crashed" };
          }
        } else projects.repairs = { skipped: "no time left" };
      }
    }
  } catch (err) {
    console.error("pulse: project checks failed", err);
    projects = { skipped: "crashed" };
  }

  return NextResponse.json({
    google,
    calendar,
    purgedTemporary,
    watch,
    projects,
    checked: prompts.length,
    ran: results.filter((r) => r.ran).length,
    results,
    drained,
    sms,
  });
}
