/**
 * a.82 - the /api/checkup split. checkup/route.ts had grown to 45 kB, the
 * second-worst file in the repo. This folder is that file taken apart at its
 * existing seams, byte for byte: this file is the frame the 15 gates hang on
 * (the step list, the shared probe, the severity arithmetic, the Ctx every
 * gate writes into); the gates live in gates-edge.ts, gates-core.ts and
 * gates-ops.ts; the report writer in report.ts; the HTTP shell stays in
 * src/app/api/checkup/route.ts. No logic changed - /check is the referee.
 */

/**
 * a.63 (E11): how long any ONE brain gets to answer the liveness ping.
 * Six of these now run at once, so the step costs the slowest provider and
 * not the sum. Well under the 300 s function ceiling even if every seat
 * hangs at the same time.
 */
export const PROVIDER_BUDGET_MS = Number(process.env.CHECKUP_PROVIDER_MS ?? "20000");

export type Severity = "critical" | "high" | "medium" | "low";

export interface Finding {
  severity: Severity;
  text: string;
  evidence?: string;
  fix?: string;
  /** a.109: a stable machine-readable name the repair policy keys on (projrepair.ts). */
  code?: string;
}

export interface StepResult {
  id: string;
  title: string;
  status: "pass" | "warn" | "fail" | "skip";
  findings: Finding[];
  metrics: Record<string, unknown>;
  repaired: string[];
  ms: number;
}

export const STEPS: { id: string; title: string; detail: string }[] = [
  { id: "version", title: "Version triplet", detail: "package.json, version.ts and the live build agree" },
  { id: "repo", title: "Repository", detail: "tree readable, source accounted for" },
  { id: "routes", title: "Route inventory", detail: "every API route answers rather than 500s" },
  { id: "auth", title: "Auth boundary", detail: "sensitive routes refuse an unauthenticated caller" },
  { id: "redteam", title: "Red team", detail: "malformed, oversized and hostile input" },
  { id: "headers", title: "Security headers", detail: "frame, sniff, referrer, permissions policy, CSP" },
  { id: "secrets", title: "Secret hygiene", detail: "no credentials committed to the repository" },
  { id: "db", title: "Database", detail: "tables, row counts, orphans" },
  { id: "memory", title: "Memory hygiene", detail: "duplicates, growth, consolidation" },
  { id: "providers", title: "AI providers", detail: "live ping and latency for every brain" },
  { id: "voice", title: "Voice chain", detail: "agent config, format contract, quota, defaults" },
  { id: "google", title: "Google integration", detail: "tokens, calendars, sync freshness" },
  { id: "soak", title: "Soak", detail: "repeated and concurrent load on the hot endpoints" },
  { id: "deploys", title: "Deployments", detail: "latest build state" },
  { id: "crons", title: "Scheduled jobs", detail: "reflect and pulse are registered" },
];

export const SENSITIVE = [
  "/api/admin/git",
  "/api/admin/deploys",
  "/api/memories",
  "/api/prompts",
  "/api/agents/setup",
  "/api/agents/token",
  "/api/checkup",
  "/api/system",
  "/api/google/accounts",
];

// Probing is read-only on purpose. Everything on this list either DOES
// something when you touch it (reflect and pulse run the nightly jobs,
// logout ends the Owner's session) or is authenticated by a bearer rather than the
// cookie, so a GET would prove nothing about it.
export const NO_PROBE = [
  "/api/agents/llm",
  "/api/helper",
  "/api/checkup",
  "/api/logout",
  "/api/login",
  "/api/reflect",
  "/api/pulse",
  "/api/google/auth",
  "/api/google/callback",
];

export const HOT = ["/api/status", "/api/overview", "/api/voicelog?compare=1"];

export function worst(findings: Finding[]): "pass" | "warn" | "fail" {
  if (findings.some((f) => f.severity === "critical" || f.severity === "high")) return "fail";
  if (findings.length) return "warn";
  return "pass";
}

export async function probe(
  url: string,
  init?: RequestInit,
  keep = 300
): Promise<{ status: number; ms: number; body: string }> {
  const t0 = Date.now();
  try {
    const r = await fetch(url, {
      ...init,
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
    });
    const body = (await r.text()).slice(0, keep);
    return { status: r.status, ms: Date.now() - t0, body };
  } catch (err) {
    return {
      status: 0,
      ms: Date.now() - t0,
      body: err instanceof Error ? err.message : "probe failed",
    };
  }
}

export interface Ctx {
  origin: string;
  cookie: string;
  allowFix: boolean;
  findings: Finding[];
  metrics: Record<string, unknown>;
  repaired: string[];
}

