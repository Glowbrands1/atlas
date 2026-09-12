import { NextRequest, NextResponse } from "next/server";
import { AttemptLimiter } from "@/lib/ratelimit";
import { clientIp } from "@/lib/auth";
import { db } from "@/db";
import { sql } from "drizzle-orm";
import { isValidSession } from "@/lib/auth";

export const runtime = "nodejs";

/**
 * a.39 - the CSP sink gets a memory.
 *
 * a.37 shipped this route deliberately amnesiac: no database, no session,
 * no body, one console.warn. That was the right shape for a report-only
 * policy being read from a desktop console with a live listener attached.
 *
 * It is the wrong shape for the promotion. The moment the policy is
 * enforced, a violation is not a note - it is the thing that broke, and the
 * call that breaks will be made from the Owner's iPhone, where there is no console
 * to attach a listener to. Vercel's Hobby runtime log is a live tail with no
 * retrievable history (confirmed s33: the deployment events API returns build
 * output only), so a violation at 9pm is unreadable at 10pm. Promoting an
 * enforced policy whose only evidence channel evaporates within the hour is
 * how you end up unable to answer "why did she go quiet?".
 *
 * So this route now writes - and everything that made the amnesiac version
 * safe is preserved explicitly, because the endpoint is still unauthenticated
 * and anyone on the internet can POST to it:
 *
 *   - Reports whose document-uri is not this origin are dropped unparsed.
 *     A forged report from somewhere else costs one string compare.
 *   - Rows are DISTINCT KINDS, not events: (directive, blocked, document)
 *     upserts and bumps a counter. Ten thousand identical violations are one
 *     row. Growth is bounded by how many ways the policy can be violated.
 *   - New kinds stop being accepted at MAX_KINDS. An attacker who forges the
 *     origin check can add at most that many rows, ever.
 *   - At most MAX_PER_POST reports are read from a single request, the 8 kB
 *     body cap survives, and every stored string is truncated to MAX_LEN.
 *   - Rows older than RETAIN_DAYS are swept on write.
 *
 * GET is session-gated and returns the table, newest first. That is the
 * evidence the promotion decision is supposed to rest on.
 *
 * Two wire formats still have to be handled. `report-uri` (still the most
 * widely supported) posts a single `{ "csp-report": {...} }` with hyphenated
 * keys; `report-to` posts an ARRAY of `{ type, body }` envelopes with
 * camelCased keys. Reading only one of them is the quiet way to end up
 * believing the policy is clean.
 */

const MAX_KINDS = 200;
const MAX_PER_POST = 10;
const MAX_LEN = 300;
const RETAIN_DAYS = 30;

let schemaReady: Promise<boolean> | null = null;
function ensureCspSchema(): Promise<boolean> {
  if (!schemaReady) {
    schemaReady = (async () => {
      try {
        await db.execute(sql`CREATE TABLE IF NOT EXISTS csp_reports (
          directive text NOT NULL,
          blocked_uri text NOT NULL,
          document_uri text NOT NULL,
          disposition text NOT NULL DEFAULT 'report',
          n integer NOT NULL DEFAULT 1,
          first_at timestamptz NOT NULL DEFAULT now(),
          last_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (directive, blocked_uri, document_uri, disposition)
        )`);
        return true;
      } catch (err) {
        console.error("csp: schema bootstrap failed", err);
        schemaReady = null;
        return false;
      }
    })();
  }
  return schemaReady;
}

// s06 - strip CR/LF/TAB before truncating. These strings are attacker-supplied
// (the route is unauthenticated) and are both logged and stored; a newline in
// one is a forged extra log line. One replace closes that.
const clip = (s: string) =>
  (s.length > MAX_LEN ? s.slice(0, MAX_LEN) : s).replace(/[\r\n\t]+/g, " ");

/**
 * a.86 - the one unauthenticated writer in the app gets a per-IP budget:
 * 60 posts a minute is more than any real page produces and far fewer than a
 * loop aimed at the database. Same limiter as login, same unforgeable key.
 */
export const CSP_POSTS_PER_MINUTE = 60;
const cspLimiter = new AttemptLimiter(60_000, CSP_POSTS_PER_MINUTE);

export async function POST(req: NextRequest) {
  try {
    const ip = clientIp(req.headers);
    const now = Date.now();
    if (cspLimiter.blocked(ip, now)) return new NextResponse(null, { status: 429 });
    cspLimiter.fail(ip, now);
    const raw = await req.text();
    if (raw.length > 8192) return new NextResponse(null, { status: 204 });

    const body = JSON.parse(raw);
    const reports: Array<Record<string, unknown>> = (
      Array.isArray(body)
        ? body
            .filter((r) => r && r.type === "csp-violation")
            .map((r) => r.body)
            .filter(Boolean)
        : [body?.["csp-report"] ?? body]
    ).slice(0, MAX_PER_POST);

    // Two sources for "us", because getting this wrong fails silently in the
    // worst direction: a mismatch would drop every real report and leave an
    // empty table looking exactly like a clean policy.
    const selfHosts = new Set<string>();
    try {
      selfHosts.add(new URL(req.url).host);
    } catch {}
    const hostHeader = req.headers.get("host");
    if (hostHeader) selfHosts.add(hostHeader);

    for (const r of reports) {
      if (!r) continue;
      const pick = (...keys: string[]) => {
        for (const k of keys) {
          const v = r[k];
          if (typeof v === "string" && v) return v;
        }
        return "?";
      };
      const directive = pick(
        "effectiveDirective",
        "effective-directive",
        "violatedDirective",
        "violated-directive"
      );
      const blocked = pick("blockedURL", "blocked-uri");
      const doc = pick("documentURL", "document-uri");
      const disposition = pick("disposition");

      // s06 - the log line moved BELOW the origin check, and every value it
      // prints is clipped first. Logging attacker-controlled strings before
      // deciding whether the report is even ours let anyone POST forged log
      // lines (newline injection) and inflate log volume regardless of origin.
      // Now a foreign report costs one string compare and one clipped line.
      let ours = false;
      try {
        ours = selfHosts.has(new URL(doc).host);
      } catch {
        ours = false;
      }
      if (!ours) {
        console.warn("[csp] dropped foreign report, doc=" + clip(doc));
        continue;
      }
      console.warn(
        "[csp] " + clip(directive) + " blocked=" + clip(blocked) + " doc=" + clip(doc)
      );

      if (!(await ensureCspSchema())) continue;
      await record(
        clip(directive),
        clip(blocked),
        clip(doc),
        clip(disposition === "?" ? "report" : disposition)
      );
    }
  } catch {
    // A malformed report is worth neither a 500 nor a log line.
  }
  return new NextResponse(null, { status: 204 });
}

async function record(
  directive: string,
  blocked: string,
  doc: string,
  disposition: string
) {
  try {
    // Bump first. Only an unseen kind costs a capacity check.
    const bumped = (await db.execute(sql`
      UPDATE csp_reports
         SET n = n + 1, last_at = now()
       WHERE directive = ${directive}
         AND blocked_uri = ${blocked}
         AND document_uri = ${doc}
         AND disposition = ${disposition}
      RETURNING n
    `)) as unknown as { n: number }[];
    if (bumped.length > 0) return;

    const counted = (await db.execute(
      sql`SELECT count(*)::int AS n FROM csp_reports`
    )) as unknown as { n: number }[];
    if ((counted[0]?.n ?? 0) >= MAX_KINDS) {
      console.warn("[csp] kind cap reached, not recording new kinds");
      return;
    }

    await db.execute(sql`
      INSERT INTO csp_reports (directive, blocked_uri, document_uri, disposition)
      VALUES (${directive}, ${blocked}, ${doc}, ${disposition})
      ON CONFLICT (directive, blocked_uri, document_uri, disposition)
      DO UPDATE SET n = csp_reports.n + 1, last_at = now()
    `);
    await db.execute(sql`
      DELETE FROM csp_reports
       WHERE last_at < now() - (${RETAIN_DAYS} * interval '1 day')
    `);
  } catch (err) {
    console.error("csp: record failed", err);
  }
}

export async function GET(req: NextRequest) {
  // a.52: this route is exempt from the proxy gate (the browser posts CSP
  // violations without a cookie), so the READ side has to check the session
  // itself. Same verifier as the gate, so the two cannot drift apart.
  const session = req.cookies.get("atlas_session")?.value;
  if (!(await isValidSession(session))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!(await ensureCspSchema())) {
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }
  const rows = (await db.execute(sql`
    SELECT directive, blocked_uri, document_uri, disposition, n, first_at, last_at
      FROM csp_reports
     ORDER BY last_at DESC
     LIMIT 50
  `)) as unknown as Array<Record<string, unknown>>;
  return NextResponse.json({
    kinds: rows.length,
    cap: MAX_KINDS,
    retainDays: RETAIN_DAYS,
    reports: rows,
  });
}
