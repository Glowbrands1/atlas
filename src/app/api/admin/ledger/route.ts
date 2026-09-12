import { NextRequest, NextResponse } from "next/server";
import { assertPrivileged } from "@/lib/authz";
import {
  askChair,
  ingestDocument,
  indexCouncil,
  indexPc,
  ledgerStatus,
  openEntrySource,
  searchLedger,
  IngestDoc,
  IngestResult,
} from "@/lib/ledger";

export const maxDuration = 300;

/**
 * a.88 - the Ledger's door (build queue item 2A).
 *
 * Auth: proxy.ts admits /api/admin/* with the CRON_SECRET bearer or the Owner's
 * session cookie. Everything here is read-only towards the world - it reads
 * documents and writes only ATLAS's own two ledger tables.
 *
 * POST { op: "status" }
 * POST { op: "ingest", docs: [{ path, title, content, project?, dateHint? }] }
 *        - the Cowork channel: Project docs the server cannot fetch itself.
 * POST { op: "run", source?: "council" | "pc" | "all", budget? }
 * POST { op: "search", q, limit?, project? }
 * POST { op: "ask", q, project? }   - a.92: chair mode (the /ledger view)
 * POST { op: "open", id }           - a.92: open an entry's source on the PC
 */
const MAX_DOCS_PER_CALL = 40;
const MAX_DOC_BYTES = 400_000;

export async function POST(req: NextRequest) {
  const deny = await assertPrivileged(req);
  if (deny) return deny;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }
  const op = body.op;
  try {
    switch (op) {
      case "status":
        return NextResponse.json(await ledgerStatus());
      case "ingest": {
        if (!Array.isArray(body.docs))
          return NextResponse.json({ error: "docs[] required" }, { status: 400 });
        const docs = body.docs.slice(0, MAX_DOCS_PER_CALL);
        const results: IngestResult[] = [];
        for (const d of docs) {
          if (!d || typeof d !== "object") continue;
          const o = d as Record<string, unknown>;
          if (typeof o.path !== "string" || typeof o.content !== "string") {
            results.push({ path: String(o.path ?? "?"), status: "skipped", note: "path and content required" });
            continue;
          }
          if (o.content.length > MAX_DOC_BYTES) {
            results.push({ path: o.path, status: "skipped", note: "too large" });
            continue;
          }
          const doc: IngestDoc = {
            origin: "doc",
            path: o.path,
            title: typeof o.title === "string" ? o.title : o.path,
            content: o.content,
            project: typeof o.project === "string" ? o.project : undefined,
            dateHint: typeof o.dateHint === "string" ? o.dateHint : null,
          };
          results.push(await ingestDocument(doc));
        }
        return NextResponse.json({ results, dropped: Math.max(0, body.docs.length - docs.length) });
      }
      case "run": {
        const source = typeof body.source === "string" ? body.source : "all";
        const budget = typeof body.budget === "number" && body.budget > 0 ? Math.floor(body.budget) : undefined;
        const out: Record<string, unknown> = {};
        if (source === "council" || source === "all") out.council = await indexCouncil(budget);
        if (source === "pc" || source === "all") out.pc = await indexPc(budget);
        out.status = await ledgerStatus();
        return NextResponse.json(out);
      }
      case "search": {
        const q = typeof body.q === "string" ? body.q.slice(0, 200) : "";
        const limit = typeof body.limit === "number" ? body.limit : 20;
        const project = typeof body.project === "string" ? body.project : undefined;
        return NextResponse.json({ hits: await searchLedger(q, limit, project) });
      }
      case "ask": {
        const q = typeof body.q === "string" ? body.q : "";
        const project = typeof body.project === "string" ? body.project : undefined;
        const r = await askChair(q, project);
        if ("error" in r) return NextResponse.json(r, { status: 200 });
        return NextResponse.json(r);
      }
      case "open": {
        const id = typeof body.id === "number" ? Math.floor(body.id) : NaN;
        if (!Number.isFinite(id))
          return NextResponse.json({ error: "id required" }, { status: 400 });
        return NextResponse.json(await openEntrySource(id));
      }
      default:
        return NextResponse.json({ error: `unknown op: ${op}` }, { status: 400 });
    }
  } catch (err) {
    console.error("admin/ledger error", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "internal error" },
      { status: 500 }
    );
  }
}
