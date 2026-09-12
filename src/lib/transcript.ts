import { db, messages } from "@/db";
import { getProvider, type ChatTurn } from "./providers";
import { asc, eq, gt, lte, sql, and } from "drizzle-orm";

/**
 * a.85 - the transcript window, and why it moves in blocks.
 *
 * Anthropic's prompt cache is a strict prefix match: tools -> system ->
 * messages, byte-identical or nothing. atlas.ts used to send the newest 20
 * messages, which is a window that slides by two on EVERY turn once a
 * conversation is past twenty messages - so the first message in the prefix
 * changed every turn and the whole transcript re-entered the cache at the
 * 1.25x write price, every turn, forever. s51's Console read put the
 * cache-read share at 29.5%; this is most of the missing 70.
 *
 * The fix is arithmetic, not a feature: the window's START only moves every
 * `step` messages. Between moves the prefix is identical and the cache hits;
 * at a move the prefix changes once and the summary below refreshes in the
 * same turn, so the two cache misses land together instead of separately.
 *
 * What falls out of the window is not forgotten: a rolling summary written
 * by the fast tier (Sonnet) rides in the stable half of the system prompt and
 * is refreshed exactly when the window moves. That caps the per-turn floor of
 * a long conversation at (summary + `min`..`min+step` messages) instead of
 * letting it grow without bound.
 */

export interface WindowPolicy {
  /** smallest number of messages kept once the window is moving */
  min: number;
  /** the window start moves only every `step` messages */
  step: number;
  /** per-message character cap for history (never applied to the newest) */
  perMessage: number;
}

export const TEXT_WINDOW: WindowPolicy = { min: 20, step: 10, perMessage: 6000 };
export const VOICE_WINDOW: WindowPolicy = { min: 10, step: 4, perMessage: 1500 };

/**
 * How many of the newest `total` messages to send. Pure so it can be pinned:
 * the answer is a function of the count alone, which is what makes the prefix
 * stable between moves.
 */
export function keptCount(total: number, p: WindowPolicy): number {
  if (total <= p.min) return total;
  const start = Math.floor((total - p.min) / p.step) * p.step;
  return total - start;
}

/** Index (0-based, from the conversation start) of the first kept message. */
export function windowStart(total: number, p: WindowPolicy): number {
  return total - keptCount(total, p);
}

/**
 * Trim long history messages deterministically. The newest message is never
 * trimmed - it is the one being answered. Everything earlier is context, and
 * a 20 kB reply from last Tuesday is not worth 5,000 tokens a turn to keep
 * verbatim when the model only needs to know it happened.
 */
export function trimHistory(turns: ChatTurn[], perMessage: number): ChatTurn[] {
  return turns.map((t, i) =>
    i === turns.length - 1 || t.content.length <= perMessage
      ? t
      : {
          role: t.role,
          content: t.content.slice(0, perMessage) + "\n[… trimmed for length]",
        }
  );
}

// ── Rolling summary ─────────────────────────────────────────────────

const SUMMARY_SYSTEM = `You are the transcript-summary module of ATLAS, the Owner's personal AI. You receive an existing running summary of a conversation (possibly empty) and the next batch of messages that are about to leave the model's context window. Fold them into ONE updated summary.

Rules:
- Third person, past tense, dense. Keep decisions, facts stated, requests made, open questions, and anything the Owner asked ATLAS to do or remember. Drop pleasantries and restatements.
- Preserve specifics that a later turn might refer back to: names, dates, numbers, file names, places.
- Under 250 words. Plain prose, no headings, no bullets.
- Respond with the summary text only.`;

let summarySchema: Promise<boolean> | null = null;
/** Two nullable columns, added lazily the way embeddings.ts adds its own. */
export function ensureSummarySchema(): Promise<boolean> {
  if (!summarySchema) {
    summarySchema = (async () => {
      try {
        await db.execute(
          sql`ALTER TABLE conversations ADD COLUMN IF NOT EXISTS summary text`
        );
        await db.execute(
          sql`ALTER TABLE conversations ADD COLUMN IF NOT EXISTS summary_through integer`
        );
        return true;
      } catch (err) {
        console.error("transcript: schema bootstrap failed", err);
        summarySchema = null;
        return false;
      }
    })();
  }
  return summarySchema;
}

export interface SummaryState {
  summary: string;
  /** id of the last message folded into `summary` (0 = none) */
  through: number;
}

export async function readSummary(conversationId: number): Promise<SummaryState> {
  if (!(await ensureSummarySchema())) return { summary: "", through: 0 };
  const rows = Array.from(
    (await db.execute(
      sql`SELECT summary, summary_through FROM conversations WHERE id = ${conversationId}`
    )) as unknown as Array<{ summary: string | null; summary_through: number | null }>
  );
  const r = rows[0];
  return { summary: r?.summary ?? "", through: r?.summary_through ?? 0 };
}

/** The summary as it appears in the system prompt's stable half. */
export function renderSummary(summary: string): string {
  const s = summary.trim();
  return s ? `EARLIER IN THIS CONVERSATION (summary of messages no longer shown):\n${s}` : "";
}

/**
 * Fold every message that is now outside the window and not yet summarised
 * into the rolling summary. Called after the reply is persisted; never fatal.
 * Returns the number of messages folded (0 when nothing moved).
 */
export async function refreshSummary(
  conversationId: number,
  policy: WindowPolicy = TEXT_WINDOW
): Promise<number> {
  const provider = getProvider();
  if (provider.id === "stub") return 0;
  if (!(await ensureSummarySchema())) return 0;

  const all = await db
    .select({ id: messages.id })
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(asc(messages.createdAt), asc(messages.id));
  const start = windowStart(all.length, policy);
  if (start === 0) return 0;
  const boundaryId = all[start - 1].id;

  const state = await readSummary(conversationId);
  const batch = await db
    .select({ role: messages.role, content: messages.content })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        gt(messages.id, state.through),
        lte(messages.id, boundaryId)
      )
    )
    .orderBy(asc(messages.createdAt), asc(messages.id));
  if (!batch.length) return 0;

  const text = batch
    .map((m) => `${m.role === "user" ? "the Owner" : "ATLAS"}: ${m.content.slice(0, 4000)}`)
    .join("\n\n");
  const { content } = await provider.chat(
    SUMMARY_SYSTEM,
    [
      {
        role: "user",
        content:
          `Existing summary:\n${state.summary || "(none)"}\n\n` +
          `Messages leaving the window:\n\n${text}`,
      },
    ],
    { tier: "fast", maxTokens: 600 }
  );
  const next = content.trim().slice(0, 3000);
  if (!next) return 0;
  await db.execute(
    sql`UPDATE conversations SET summary = ${next}, summary_through = ${boundaryId} WHERE id = ${conversationId}`
  );
  return batch.length;
}
