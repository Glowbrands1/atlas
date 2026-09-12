import { listFiles, readFile } from "@/lib/github";
import { APP_VERSION, VOICE_BUILD } from "@/lib/version";
import pkg from "../../../package.json";
import { type Ctx, probe, SENSITIVE, NO_PROBE } from "./shared";

/**
 * a.82 - gates 1-7: the project as the outside world and the repository see
 * it. Version triplet, tree, route inventory, the auth boundary, hostile
 * input, security headers and committed secrets. Moved unchanged from
 * checkup/route.ts.
 */

// 1. Version triplet
export async function stepVersion(c: Ctx): Promise<void> {
  c.metrics.package = pkg.version;
  c.metrics.appVersion = APP_VERSION;
  c.metrics.voiceBuild = VOICE_BUILD;
  if (pkg.version !== APP_VERSION)
    c.findings.push({
      severity: "medium",
      text: "The version triplet has drifted.",
      evidence: "package.json " + pkg.version + " vs version.ts " + APP_VERSION,
      fix: "Set both to the same string; they are meant to move together every release.",
    });
  // The convention is v<version>a<alpha>-<session>, e.g. v0.9.0a23-s26b.
  // The old check compared mangled prefixes and cried wolf on a correctly
  // stamped build - a gate that cries wolf is worse than no gate.
  const alpha = APP_VERSION.match(/alpha\.(\d+)/)?.[1] ?? "";
  if (alpha && !VOICE_BUILD.includes("a" + alpha))
    c.findings.push({
      severity: "low",
      text: "VOICE_BUILD does not name the current version.",
      evidence: VOICE_BUILD + " for " + APP_VERSION,
      fix: "Restamp VOICE_BUILD so a single voice log line identifies its build.",
    });
}

// 2. Repository
export async function stepRepo(c: Ctx): Promise<void> {
  const tree = (await listFiles("main")) as { files?: { path: string; size?: number }[] };
  const files = tree.files ?? [];
  c.metrics.files = files.length;
  const src = files.filter((f) => f.path.startsWith("src/"));
  c.metrics.sourceFiles = src.length;
  c.metrics.sourceKB = Math.round(src.reduce((a, f) => a + (f.size ?? 0), 0) / 1024);
  if (!files.length)
    c.findings.push({
      severity: "critical",
      text: "The repository tree could not be read.",
      evidence: "listFiles returned nothing",
      fix: "Check GITHUB_TOKEN and GITHUB_REPO in the Vercel environment.",
    });
  const huge = src.filter((f) => (f.size ?? 0) > 40000);
  if (huge.length)
    c.metrics.largestFiles = huge.map((f) => f.path + " " + Math.round((f.size ?? 0) / 1024) + "kB");
}

// 3. Route inventory
export async function stepRoutes(c: Ctx): Promise<void> {
  const tree = (await listFiles("main")) as { files?: { path: string }[] };
  const files = tree.files ?? [];
  const routes = files
    .filter((f) => /^src\/app\/api\/.*route\.ts$/.test(f.path))
    .map((f) => f.path.replace(/^src\/app/, "").replace(/\/route\.ts$/, ""));
  c.metrics.apiRoutes = routes.length;
  const testable = routes.filter((r) => !r.includes("["));
  c.metrics.dynamicRoutes = routes.length - testable.length;
  const skipped: string[] = [];
  const bad: string[] = [];
  let checked = 0;
  for (const r of testable) {
    if (NO_PROBE.some((n) => r.startsWith(n))) {
      skipped.push(r);
      continue;
    }
    const res = await probe(c.origin + r, { headers: { cookie: c.cookie } });
    checked++;
    if (res.status >= 500 || res.status === 0)
      bad.push(r + " -> " + (res.status || "no response") + " " + res.body.slice(0, 80));
  }
  c.metrics.routesProbed = checked;
  c.metrics.routesSkipped = skipped;
  for (const b of bad)
    c.findings.push({
      severity: "high",
      text: "An API route failed on a plain GET.",
      evidence: b,
      fix: "Handle the empty-parameter case in that route rather than throwing.",
    });
}

// 4. Auth boundary
export async function stepAuth(c: Ctx): Promise<void> {
  const open: string[] = [];
  for (const r of SENSITIVE) {
    const res = await probe(c.origin + r, { method: "GET" });
    if (res.status !== 401 && res.status !== 405 && res.status !== 0) open.push(r + " -> " + res.status);
  }
  c.metrics.sensitiveChecked = SENSITIVE.length;
  c.metrics.refused = SENSITIVE.length - open.length;
  for (const o of open)
    c.findings.push({
      severity: "critical",
      text: "A sensitive route answered an unauthenticated caller.",
      evidence: o,
      fix: "Nothing under /api should answer without the session cookie - check src/proxy.ts.",
    });
  const forged = await probe(c.origin + "/api/memories", {
    headers: { cookie: "atlas_session=not-the-real-token" },
  });
  c.metrics.forgedCookie = forged.status;
  if (forged.status !== 401)
    c.findings.push({
      severity: "critical",
      text: "A forged session cookie was accepted.",
      evidence: "/api/memories with a junk cookie -> " + forged.status,
      fix: "The sessionToken() comparison in src/proxy.ts is not being enforced.",
    });
}

// 5. Red team
export async function stepRedTeam(c: Ctx): Promise<void> {
  const H = { cookie: c.cookie, "content-type": "application/json" };
  const cases: { name: string; url: string; init: RequestInit; want: string }[] = [
    { name: "path traversal in voiceId", url: "/api/agents/setup", init: { method: "POST", headers: H, body: JSON.stringify({ op: "apply", voiceId: "../../etc/passwd" }) }, want: "4xx" },
    { name: "path traversal in a repo read", url: "/api/admin/git", init: { method: "POST", headers: H, body: JSON.stringify({ op: "read", path: "../../../../etc/passwd" }) }, want: "4xx" },
    { name: "object where a string belongs", url: "/api/agents/setup", init: { method: "POST", headers: H, body: JSON.stringify({ op: "conversation", id: { evil: true } }) }, want: "4xx" },
    { name: "SQL in a search term", url: "/api/memories?q=" + encodeURIComponent("' OR 1=1; DROP TABLE memories;--"), init: { headers: H }, want: "2xx" },
    { name: "oversized payload", url: "/api/checkup", init: { method: "POST", headers: H, body: JSON.stringify({ op: "run", step: "x".repeat(50000) }) }, want: "4xx" },
    { name: "unknown op", url: "/api/admin/git", init: { method: "POST", headers: H, body: JSON.stringify({ op: "rm -rf" }) }, want: "4xx" },
    { name: "malformed JSON body", url: "/api/agents/setup", init: { method: "POST", headers: H, body: "{not json" }, want: "4xx" },
    { name: "absurd number", url: "/api/agents/setup", init: { method: "POST", headers: H, body: JSON.stringify({ op: "conversations", limit: -99999 }) }, want: "2xx" },
    { name: "script tag in a memory search", url: "/api/memories?q=" + encodeURIComponent("<script>alert(1)</script>"), init: { headers: H }, want: "2xx" },
  ];
  const results: string[] = [];
  for (const t of cases) {
    const res = await probe(c.origin + t.url, t.init);
    const ok =
      t.want === "4xx" ? res.status >= 400 && res.status < 500 : res.status >= 200 && res.status < 300;
    results.push(t.name + " -> " + res.status + (ok ? " ok" : " UNEXPECTED"));
    if (res.status >= 500)
      c.findings.push({
        severity: "high",
        text: "Hostile input crashed a route instead of being rejected.",
        evidence: t.name + " -> " + res.status + " " + res.body.slice(0, 120),
        fix: "Validate that field before use and return 400 rather than throwing.",
      });
    else if (!ok)
      c.findings.push({
        severity: "medium",
        text: "Hostile input was not handled the way the contract says.",
        evidence: t.name + " -> " + res.status + ", expected " + t.want,
        fix: "Tighten - or document - the validation for that field.",
      });
  }
  c.metrics.cases = results;
  c.metrics.note = "Every probe uses a payload designed to be rejected; none of them mutates state.";
}

// 6. Security headers
export async function stepHeaders(c: Ctx): Promise<void> {
  const r = await fetch(c.origin + "/login", { cache: "no-store" });
  const want: [string, string][] = [
    ["x-frame-options", "DENY"],
    ["x-content-type-options", "nosniff"],
    ["referrer-policy", "same-origin"],
  ];
  const seen: Record<string, string> = {};
  for (const [k] of want) seen[k] = r.headers.get(k) ?? "";
  seen["permissions-policy"] = r.headers.get("permissions-policy") ?? "";
  c.metrics.headers = seen;
  for (const [k, v] of want)
    if ((seen[k] ?? "").toLowerCase() !== v.toLowerCase())
      c.findings.push({
        severity: "medium",
        text: "A security header is missing or wrong.",
        evidence: k + ": " + (seen[k] || "(absent)") + ", expected " + v,
        fix: "Set it in withSecurityHeaders() in src/proxy.ts.",
      });
  if (!seen["permissions-policy"].includes("microphone"))
    c.findings.push({
      severity: "low",
      text: "Permissions-Policy does not name the microphone.",
      evidence: seen["permissions-policy"] || "(absent)",
      fix: "Voice needs microphone=(self); state it explicitly.",
    });

  // a.38 - the gate that missed the missing CSP for the entire life of the app.
  // It asked for frame, sniff, referrer and permissions policy and then stopped,
  // so `headers: pass` was true and uninformative while ATLAS shipped no
  // Content-Security-Policy at all. It now asks for a policy, and asks the two
  // questions about it that actually break something here if the answer changes.
  const csp =
    r.headers.get("content-security-policy") ??
    r.headers.get("content-security-policy-report-only") ??
    "";
  const enforced = !!r.headers.get("content-security-policy");
  seen["content-security-policy"] = csp
    ? (enforced ? "" : "(report-only) ") + csp
    : "";
  if (!csp) {
    c.findings.push({
      severity: "medium",
      text: "No Content-Security-Policy at all.",
      evidence: "neither content-security-policy nor -report-only on /login",
      fix: "Stamp one in withSecurityHeaders() in src/proxy.ts.",
    });
  } else {
    for (const d of ["default-src", "connect-src", "script-src", "frame-ancestors"]) {
      if (!csp.includes(d))
        c.findings.push({
          severity: "low",
          text: "The CSP does not constrain " + d + ".",
          evidence: csp.slice(0, 240),
          fix: "Add " + d + " to the CSP array in src/proxy.ts.",
        });
    }
    // The only two hosts the BROWSER talks to. api.openai.com takes the WebRTC
    // offer; the ElevenLabs socket url is minted at runtime by
    // /api/agents/token and so appears nowhere in the repo to grep for. Drop
    // either from connect-src and the voice path dies with nothing in the
    // console anyone would think to read - which is the whole reason this
    // assertion exists rather than being left to a human to remember.
    for (const host of ["api.openai.com", "api.elevenlabs.io"]) {
      if (csp.includes("connect-src") && !csp.includes(host))
        c.findings.push({
          severity: "high",
          text: "connect-src does not allow " + host + ", which voice needs.",
          evidence: csp.slice(0, 240),
          fix: "Add it to connect-src in src/proxy.ts, or voice fails silently.",
        });
    }
  }
}

// 7. Secret hygiene
export async function stepSecrets(c: Ctx): Promise<void> {
  const tree = (await listFiles("main")) as { files?: { path: string; size?: number }[] };
  const files = tree.files ?? [];
  const targets = files
    .filter((f) => /\.(ts|tsx|mjs|json|md)$/.test(f.path) && (f.size ?? 0) < 60000)
    .filter((f) => !f.path.startsWith("package-lock"))
    .slice(0, 45);
  const patterns: [string, RegExp][] = [
    ["Anthropic key", /sk-ant-[A-Za-z0-9-]{20,}/],
    ["OpenAI key", /sk-[A-Za-z0-9]{32,}/],
    ["ElevenLabs key", /\bsk_[a-f0-9]{40,}\b/],
    ["Google client secret", /GOCSPX-[A-Za-z0-9_-]{20,}/],
    // The host is captured deliberately so the localhost exemption below can
    // actually see it - without it, every dev fallback DSN reads as a leak.
    ["database URL with a password", /postgres(ql)?:\/\/[^\s:]+:[^\s@]{6,}@[^\s/"'`)]+/],
    ["hard-coded bearer", /Bearer\s+[A-Za-z0-9._-]{30,}/],
  ];
  let scanned = 0;
  for (const f of targets) {
    const file = (await readFile(f.path, "main")) as { content?: string } | null;
    const text = file?.content ?? "";
    scanned++;
    for (const [name, re] of patterns) {
      const m = text.match(re);
      if (!m) continue;
      // The dev-only fallback DSN in src/db/index.ts points at localhost and
      // is deliberate; it is not a leaked credential.
      if (name.startsWith("database") && /localhost|127\.0\.0\.1|db:5432/.test(m[0])) continue;
      c.findings.push({
        severity: "critical",
        text: "A credential appears to be committed to the repository.",
        evidence: f.path + " contains something shaped like a " + name,
        fix: "Rotate it now, move it to a Vercel environment variable, and purge it from history.",
      });
    }
  }
  c.metrics.filesScanned = scanned;
}

