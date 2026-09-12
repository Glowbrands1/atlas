import { NextRequest, NextResponse } from "next/server";
import { APP_VERSION } from "@/lib/version";
import { STEPS, worst, type Ctx, type StepResult } from "@/lib/checkup/shared";
import {
  stepVersion,
  stepRepo,
  stepRoutes,
  stepAuth,
  stepRedTeam,
  stepHeaders,
  stepSecrets,
} from "@/lib/checkup/gates-edge";
import {
  stepDb,
  stepMemory,
  stepProviders,
  stepVoice,
  stepGoogle,
} from "@/lib/checkup/gates-core";
import { stepSoak, stepDeploys, stepCrons } from "@/lib/checkup/gates-ops";
import { writeReport } from "@/lib/checkup/report";

// a.82: this file was 45 kB and held all 15 gates; they now live in
// src/lib/checkup/, moved byte for byte. What remains is the HTTP shell:
// the op protocol below, and the dispatch table at the bottom.

export const maxDuration = 300;

/**
 * POST /api/checkup - the deep check (v0.9 alpha.22, s26, the Owner's ask).
 *
 * One button that runs a full analysis of every minute detail and broad
 * function of the project, red-teams it, soaks it, repairs what is safe to
 * repair, and reports in the Owner's /brief and /rate formats.
 *
 * A single Vercel Hobby request dies at 60 seconds, nowhere near enough for
 * a real audit, so the work is SPLIT INTO GATES and the browser drives them
 * one at a time. That is the only way to run a multi-minute check on the free
 * plan - with the side benefit that the Owner watches it happen.
 *
 * ops:
 *   { op: "plan" }             -> the ordered gate list
 *   { op: "run", step, fix? }  -> run exactly one gate
 *   { op: "report", results }  -> Claude writes the brief and the scorecard
 *
 * Read-only by default. "fix" only ever performs repairs from the safe list:
 * configuration that can be re-derived. Never code, never data. Shipping code
 * stays behind the Owner's explicit go, as it always has.
 */

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as {
    op?: string;
    step?: string;
    fix?: boolean;
    results?: StepResult[];
  } | null;
  const origin = new URL(req.url).origin;
  const cookie = req.headers.get("cookie") ?? "";

  if (body?.op === "plan") return NextResponse.json({ steps: STEPS, version: APP_VERSION });
  if (body?.op === "report") return NextResponse.json(await writeReport(body.results ?? []));
  if (body?.op !== "run") return NextResponse.json({ error: "unknown op" }, { status: 400 });

  const meta = STEPS.find((s) => s.id === body.step);
  if (!meta) return NextResponse.json({ error: "unknown step" }, { status: 400 });

  const c: Ctx = {
    origin,
    cookie,
    allowFix: body.fix === true,
    findings: [],
    metrics: {},
    repaired: [],
  };

  const t0 = Date.now();
  try {
    await runStep(meta.id, c);
  } catch (err) {
    c.findings.push({
      severity: "high",
      text: "The " + meta.title + " gate crashed and could not complete.",
      evidence: err instanceof Error ? err.message.slice(0, 200) : "unknown error",
      fix: "A gate that cannot run is itself a defect - read the evidence above.",
    });
  }

  const result: StepResult = {
    id: meta.id,
    title: meta.title,
    status: worst(c.findings),
    findings: c.findings,
    metrics: c.metrics,
    repaired: c.repaired,
    ms: Date.now() - t0,
  };
  return NextResponse.json(result);
}

async function runStep(id: string, c: Ctx): Promise<void> {
  if (id === "version") return stepVersion(c);
  if (id === "repo") return stepRepo(c);
  if (id === "routes") return stepRoutes(c);
  if (id === "auth") return stepAuth(c);
  if (id === "redteam") return stepRedTeam(c);
  if (id === "headers") return stepHeaders(c);
  if (id === "secrets") return stepSecrets(c);
  if (id === "db") return stepDb(c);
  if (id === "memory") return stepMemory(c);
  if (id === "providers") return stepProviders(c);
  if (id === "voice") return stepVoice(c);
  if (id === "google") return stepGoogle(c);
  if (id === "soak") return stepSoak(c);
  if (id === "deploys") return stepDeploys(c);
  if (id === "crons") return stepCrons(c);
}

