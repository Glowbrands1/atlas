/**
 * a.65, item E8 - validating a correction to something ATLAS already believes.
 *
 * E8 was "sweep the memories for the wrong year". Doing the sweep turned up
 * the reason it could not be finished: **nothing in ATLAS can correct a memory
 * once it is written.** The Memory page is a browser, /api/memories is GET
 * only, and none of the 25 tools can touch a stored memory. She can learn a
 * thing wrongly and never unlearn it - which is a strange gap in a system
 * whose entire premise is remembering.
 *
 * a.62 is the worked example. <now> carried no year, so she supplied one from
 * training, and two memories went in a year behind reality. Fixing the clock
 * stopped the bleeding; it could not touch what had already been written.
 *
 * ── One thing this deliberately does NOT do ──────────────────────────────
 * There is no ATLAS tool for it, and there should not be one yet. a.53 exists
 * because anyone who can send the Owner an email can put text in front of her; a
 * tool that rewrites her own memory is the single most attractive target on
 * that surface, and "quietly edit what she believes" is a far better attack
 * than "make her run a command". The route sits behind the session gate, for
 * the Owner and for a session working on their behalf. The tool catalog is unchanged.
 *
 * Pure, so it can be tested without a database or an embedding call.
 */

export interface MemoryPatch {
  id: number;
  /** Replacement text, already trimmed. Absent means leave it alone. */
  content?: string;
  /** false retires the memory without destroying it. */
  active?: boolean;
}

export interface ParsedPatch {
  ok: boolean;
  patch?: MemoryPatch;
  issues: string[];
}

/** Long enough for anything real, short enough to be a sentence not a file. */
export const MAX_MEMORY_CHARS = 2000;

export function parseMemoryPatch(body: unknown): ParsedPatch {
  const issues: string[] = [];
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { ok: false, issues: ["body must be an object"] };

  const b = body as Record<string, unknown>;

  const rawId = typeof b.id === "string" && b.id.trim() !== "" ? Number(b.id) : b.id;
  const id = typeof rawId === "number" && Number.isFinite(rawId) ? Math.trunc(rawId) : NaN;
  // Upper bound is int4 max: a bigger value is "out of range" at the DB, an
  // unhandled 500. Reject it here as a plain 400 instead.
  if (!Number.isFinite(id) || id <= 0 || id > 2147483647)
    issues.push("id must be a positive integer");

  const patch: MemoryPatch = { id: Number.isFinite(id) ? id : 0 };

  if (b.content !== undefined && b.content !== null) {
    if (typeof b.content !== "string") issues.push("content must be a string");
    else {
      // Strip C0 control chars / NUL first (Postgres text can't store 0x00 —
      // an unstripped NUL is a 500 on the update). Filtered, not regex, so no
      // control character appears literally in this source.
      const cleaned = Array.from(b.content)
        .filter((ch) => {
          const n = ch.codePointAt(0) ?? 0;
          return n > 31 && n !== 127;
        })
        .join("");
      const trimmed = cleaned.trim();
      // Blanking a memory is a deletion wearing an edit's clothes. If the
      // memory is wrong, retire it with active:false and keep the record of
      // having believed it.
      if (!trimmed) issues.push("content cannot be blank — use active:false to retire a memory");
      else if (trimmed.length > MAX_MEMORY_CHARS)
        issues.push("content is longer than " + MAX_MEMORY_CHARS + " characters");
      else patch.content = trimmed;
    }
  }

  if (b.active !== undefined && b.active !== null) {
    if (typeof b.active === "boolean") patch.active = b.active;
    else if (b.active === "true") patch.active = true;
    else if (b.active === "false") patch.active = false;
    else issues.push("active must be true or false");
  }

  if (patch.content === undefined && patch.active === undefined && !issues.length)
    issues.push("nothing to change — send content, active, or both");

  return issues.length ? { ok: false, issues } : { ok: true, patch, issues };
}

/**
 * Whether a change to the text needs the embedding regenerated.
 *
 * It always does when the text moves, and it never does for active alone -
 * and getting that backwards is silent: retrieval would keep matching the
 * old sentence while the Memory page showed the new one.
 */
export function needsReembed(patch: MemoryPatch): boolean {
  return patch.content !== undefined;
}
