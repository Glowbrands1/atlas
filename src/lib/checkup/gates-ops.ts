import { readFile } from "@/lib/github";
import { type Ctx, probe, HOT } from "./shared";

/**
 * a.82 - gates 13-15: how it behaves under load and in production. Soak,
 * deployments, scheduled jobs. Moved unchanged from checkup/route.ts.
 */

// 13. Soak
export async function stepSoak(c: Ctx): Promise<void> {
  const rounds = 8;
  const out: Record<string, unknown> = {};
  for (const path of HOT) {
    const times: number[] = [];
    let errors = 0;
    for (let i = 0; i < rounds; i++) {
      const r = await probe(c.origin + path, { headers: { cookie: c.cookie } });
      if (r.status !== 200) errors++;
      else times.push(r.ms);
    }
    times.sort((a, b) => a - b);
    const p50 = times[Math.floor(times.length * 0.5)] ?? 0;
    const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))] ?? 0;
    out[path] = { requests: rounds, errors, p50, p95 };
    if (errors > 0)
      c.findings.push({
        severity: errors > rounds / 2 ? "high" : "medium",
        text: "A hot endpoint failed under repeated load.",
        evidence: path + ": " + errors + " of " + rounds + " requests failed",
        fix: "Read that route's function logs; intermittent failure here is felt on every page.",
      });
    if (p95 > 3000)
      c.findings.push({
        severity: "medium",
        text: "A hot endpoint is slow at the tail.",
        evidence: path + " p95 " + p95 + "ms",
        fix: "Cache or narrow the query behind it; every page waits on this.",
      });
  }
  const burst = await Promise.all(
    Array.from({ length: 6 }, () => probe(c.origin + "/api/status", { headers: { cookie: c.cookie } }))
  );
  const bad = burst.filter((b) => b.status !== 200).length;
  out.burst = { parallel: 6, failed: bad };
  if (bad)
    c.findings.push({
      severity: "high",
      text: "Parallel requests to /api/status failed.",
      evidence: bad + " of 6 concurrent requests failed",
      fix: "Suspect the Postgres pool - postgres-js is configured with max 5.",
    });
  c.metrics.soak = out;
}

// 14. Deployments
export async function stepDeploys(c: Ctx): Promise<void> {
  const res = await probe(
    c.origin + "/api/admin/deploys",
    { method: "POST", headers: { cookie: c.cookie, "content-type": "application/json" }, body: JSON.stringify({ op: "list", limit: 5 }) },
    8000
  );
  if (res.status !== 200) {
    c.findings.push({
      severity: "low",
      text: "The deploy observatory did not answer.",
      evidence: "status " + res.status,
      fix: "Check VERCEL_TOKEN; this is diagnostics only, not a production path.",
    });
    return;
  }
  const data = JSON.parse(res.body || "{}") as { deployments?: { state: string; sha: string; message: string }[] };
  const list = data.deployments ?? [];
  c.metrics.recent = list.map((d) => d.state + " " + String(d.sha).slice(0, 7));
  const latest = list[0];
  if (latest && latest.state === "ERROR")
    c.findings.push({
      severity: "high",
      text: "The most recent deployment failed to build.",
      evidence: String(latest.sha).slice(0, 7) + " " + String(latest.message).slice(0, 60),
      fix: "Read the build log and fix it before shipping anything else.",
    });
}

// 15. Scheduled jobs
export async function stepCrons(c: Ctx): Promise<void> {
  const file = (await readFile("vercel.json", "main")) as { content?: string } | null;
  const text = file?.content ?? "";
  for (const path of ["/api/reflect", "/api/pulse"])
    if (!text.includes(path))
      c.findings.push({
        severity: "medium",
        text: "A scheduled job is not registered.",
        evidence: path + " is absent from the crons in vercel.json",
        fix: "Add it to the crons array; the Hobby plan allows two.",
      });
  const count = (text.match(/"path"/g) ?? []).length;
  c.metrics.cronCount = count;
  if (count > 2)
    c.findings.push({
      severity: "high",
      text: "More scheduled jobs are declared than the plan allows.",
      evidence: count + " declared, the Hobby plan permits 2",
      fix: "Merge them behind one entry point, or upgrade the Vercel plan.",
    });
}

