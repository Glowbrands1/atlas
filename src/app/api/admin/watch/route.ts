import { NextRequest, NextResponse } from "next/server";
import { assertPrivileged } from "@/lib/authz";
import {
  addSource,
  describeMissing,
  listItems,
  listSources,
  runWatch,
  seedSources,
  setItemSaved,
  setSourceEnabled,
  watchStatus,
  type SeedSource,
  type SourceCategory,
  type SourceKind,
} from "@/lib/watch";
import { DIGEST_DEADLINE_ROUTE_MS, buildDigest, digestDue, emailDigest, listDigests } from "@/lib/watchdigest";

export const maxDuration = 300;

/**
 * a.95 - Watch's door (build queue item 3A).
 *
 * Auth: proxy.ts admits /api/admin/* with the CRON_SECRET bearer or the Owner's
 * session cookie. Read-only towards the world - it fetches public pages and
 * feeds and writes only ATLAS's two watch tables.
 *
 * POST { op: "status" }
 * POST { op: "sources" }
 * POST { op: "seed" }                          - insert the seed list (idempotent)
 * POST { op: "add", name, url, feedUrl?, kind?, pattern?, category?, note? }
 * POST { op: "enable", id, enabled }
 * POST { op: "run", perSource?, onlyId? }      - the weekly pass, on demand
 * POST { op: "describe", limit? }             - a.97: "why" lines for items that have none
 * POST { op: "items", limit?, sourceId?, sinceDays?, savedOnly? }
 * POST { op: "save", id, saved }               - the swipe file (3B's button)
 * POST { op: "digest", email? }                - a.99: build (and email) the weekly digest now
 * POST { op: "digests", limit? }               - a.99: the archive, newest first
 * POST { op: "digest_send", id }               - a.99: (re)send one digest to the Owner
 */
const KINDS: SourceKind[] = ["feed", "html", "manual"];
const CATEGORIES: SourceCategory[] = ["gallery", "community", "craft", "motion", "type", "architecture", "social"];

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
  const num = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : undefined;
  try {
    switch (op) {
      case "status":
        return NextResponse.json(await watchStatus());
      case "sources":
        return NextResponse.json({ sources: await listSources() });
      case "seed":
        return NextResponse.json(await seedSources());
      case "add": {
        const kind = KINDS.includes(body.kind as SourceKind) ? (body.kind as SourceKind) : body.feedUrl ? "feed" : body.pattern ? "html" : "manual";
        const category = CATEGORIES.includes(body.category as SourceCategory) ? (body.category as SourceCategory) : "gallery";
        const seed: SeedSource = {
          name: typeof body.name === "string" ? body.name.trim().slice(0, 120) : "",
          url: typeof body.url === "string" ? body.url.trim() : "",
          feedUrl: typeof body.feedUrl === "string" ? body.feedUrl.trim() : undefined,
          kind,
          pattern: typeof body.pattern === "string" ? body.pattern : undefined,
          category,
          loginRequired: body.loginRequired === true,
          enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
          note: typeof body.note === "string" ? body.note.slice(0, 300) : undefined,
        };
        const r = await addSource(seed);
        return NextResponse.json(r, { status: "error" in r ? 400 : 200 });
      }
      case "enable": {
        const id = num(body.id);
        if (id === undefined || typeof body.enabled !== "boolean")
          return NextResponse.json({ error: "id and enabled required" }, { status: 400 });
        return NextResponse.json({ ok: await setSourceEnabled(id, body.enabled) });
      }
      case "run":
        return NextResponse.json(await runWatch({ perSource: num(body.perSource), onlyId: num(body.onlyId) }));
      case "describe":
        return NextResponse.json(await describeMissing(num(body.limit)));
      case "items":
        return NextResponse.json({
          items: await listItems({
            limit: num(body.limit),
            sourceId: num(body.sourceId),
            sinceDays: num(body.sinceDays),
            savedOnly: body.savedOnly === true,
          }),
        });
      case "save": {
        const id = num(body.id);
        if (id === undefined || typeof body.saved !== "boolean")
          return NextResponse.json({ error: "id and saved required" }, { status: 400 });
        return NextResponse.json({ ok: await setItemSaved(id, body.saved) });
      }
      case "digest":
        return NextResponse.json(
          await buildDigest({ email: body.email !== false, deadlineMs: num(body.deadlineMs) ?? DIGEST_DEADLINE_ROUTE_MS })
        );
      case "digests":
        return NextResponse.json({ digests: await listDigests(num(body.limit)), due: await digestDue() });
      case "digest_send": {
        const id = num(body.id);
        if (id === undefined) return NextResponse.json({ error: "id required" }, { status: 400 });
        return NextResponse.json(await emailDigest(id));
      }
      default:
        return NextResponse.json({ error: `unknown op: ${op}` }, { status: 400 });
    }
  } catch (err) {
    console.error("admin/watch error", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "internal error" },
      { status: 500 }
    );
  }
}
