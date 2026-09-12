/**
 * a.51 - retry, failover, and the promise that a turn never goes missing.
 *
 * The defect this file closes, from claude/atlas-brain-triage-s39.md and
 * confirmed in source in s43: getProvider() picked one brain and called it
 * bare. A 429 propagated straight to `500 "ATLAS hit an internal error"` while
 * five live providers sat idle. Worse, atlasRespond writes the user's message
 * to the database at step 1 and calls the provider at step 4 - so the failure
 * left an ORPHANED user message with no reply, which reads to the Owner as a
 * corrupted conversation rather than a provider having a bad minute.
 *
 * Everything here is a pure function over plain data, deliberately: the whole
 * point is that the failure path can be exercised without inducing a real
 * outage. `sleep` is injectable for the same reason.
 */

export interface FailureNote {
  provider: string;
  message: string;
  status: number | null;
  transient: boolean;
}

export class AllProvidersFailed extends Error {
  constructor(public failures: FailureNote[]) {
    super(
      "every brain failed: " +
        failures.map((f) => `${f.provider} (${f.status ?? "?"})`).join(", ")
    );
    this.name = "AllProvidersFailed";
  }
}

/** The message off any thrown thing, without assuming it is an Error. */
/**
 * a.63 - race one call against its own clock.
 *
 * Promoted out of council.ts, where it was private and where a second copy
 * was about to be written for the checkup gate. Two copies of a timeout is
 * how two different definitions of "too long" get shipped.
 *
 * Two things it does that the original did not:
 *
 * 1. **It clears its own timer.** The original left a pending setTimeout
 *    behind on every call that finished first. On a serverless function that
 *    is a timer holding the instance awake after the work is done.
 * 2. **It throws a typed error**, so a caller can tell "this provider is
 *    slow" from "this provider is broken" without matching on a string. The
 *    message is unchanged, so anything already reading it still works.
 *
 * Note what this is NOT. s44's lesson says gate the START of an attempt and
 * never abort one in flight, and that stands for budgets wrapped around work
 * that is making progress. This is the other case: a socket that may never
 * answer at all has no other stop, and without it one hung provider takes
 * the whole function down with it.
 */
export class BudgetExceeded extends Error {
  constructor(
    readonly label: string,
    readonly ms: number
  ) {
    super(label + " exceeded " + ms + "ms");
    this.name = "BudgetExceeded";
  }
}

export function withBudget<T>(
  promise: Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BudgetExceeded(label, ms)), ms);
  });
  return Promise.race([promise, budget]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err) ?? String(err);
  } catch {
    return String(err);
  }
}

/**
 * The HTTP status behind a failure, or null when there isn't one.
 *
 * Two shapes reach here. The Anthropic SDK throws an APIError carrying
 * `.status`. The OpenAI-compatible and Gemini adapters throw a plain Error
 * whose message is `"<id> API <status>: <body>"` - so the status is only
 * read from that exact form, never from a bare three-digit number that could
 * as easily be a token count in a body.
 */
export function errorStatus(err: unknown): number | null {
  if (err && typeof err === "object") {
    const s = (err as { status?: unknown }).status;
    if (typeof s === "number" && s >= 100 && s < 600) return s;
  }
  const m = errorMessage(err).match(/\bAPI\s+(\d{3})\b/);
  return m ? Number(m[1]) : null;
}

/**
 * s42's lesson, in code: "a 429 quota message is not weather - a billing
 * refusal is definitive on the first read." A rate limit clears in a second;
 * an exhausted quota does not clear at all, and retrying it just spends the
 * turn's budget before failing over to a brain that would have answered.
 */
export function isQuotaRefusal(message: string): boolean {
  return /quota|billing|insufficient|credit balance|payment|exceeded your current|free tier|not enabled|suspended/i.test(
    message
  );
}

/**
 * Worth trying the SAME brain again? Only for things that genuinely pass:
 * overload, rate limiting, gateway hiccups, dropped sockets. A 400/401/403
 * is a fact about the request or the key and will be just as true in 400ms.
 */
export function isTransient(err: unknown): boolean {
  const msg = errorMessage(err);
  const status = errorStatus(err);
  if (status === 429) return !isQuotaRefusal(msg);
  if (status !== null) {
    if (status === 408 || status === 425 || status === 529) return true;
    if (status >= 500) return true;
    return false;
  }
  return /\boverloaded\b|\btimed? ?out\b|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|fetch failed|network error|aborted/i.test(
    msg
  );
}

/** 400ms, 800ms, 1600ms, ... capped at 4s. Deterministic, so it is testable. */
export function backoffMs(attempt: number, base = 400, cap = 4000): number {
  if (attempt < 1) return 0;
  return Math.min(cap, base * 2 ** (attempt - 1));
}

/**
 * The order to try brains in: the preferred one first, then everyone else in
 * registry order. Deduped, and never empty when anything at all is available.
 */
export function failoverChain<T extends { id: string }>(
  available: T[],
  preferredId?: string
): T[] {
  const preferred = preferredId
    ? available.filter((p) => p.id === preferredId)
    : [];
  const rest = available.filter((p) => p.id !== preferredId);
  const seen = new Set<string>();
  return [...preferred, ...rest].filter((p) =>
    seen.has(p.id) ? false : (seen.add(p.id), true)
  );
}

export interface Candidate<T> {
  id: string;
  run: () => Promise<T>;
}

export interface FailoverOpts {
  /** Extra attempts at the SAME brain before moving on. Default 1. */
  retries?: number;
  /** Injected so tests do not actually wait. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Stop starting NEW attempts past this timestamp. An attempt already in
   * flight is never aborted - a budget that can kill the call it is wrapping
   * is a budget that loses the answer it was protecting.
   */
  deadline?: number;
  now?: () => number;
  /** Called when a brain is about to be abandoned for the next one. */
  onFailover?: (from: string, to: string, note: FailureNote) => void;
}

export interface FailoverResult<T> {
  value: T;
  providerUsed: string;
  /** True when the answer did NOT come from the first brain we wanted. */
  degraded: boolean;
  failures: FailureNote[];
}

const defaultSleep = (ms: number) =>
  new Promise<void>((r) => setTimeout(r, ms));

/**
 * Try each candidate in turn, retrying a candidate only for transient
 * failures. Throws AllProvidersFailed when nothing answered - callers are
 * expected to catch that and still write SOMETHING back to the conversation.
 */
export async function runWithFailover<T>(
  candidates: Candidate<T>[],
  opts: FailoverOpts = {}
): Promise<FailoverResult<T>> {
  const retries = opts.retries ?? 1;
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const failures: FailureNote[] = [];
  if (!candidates.length) throw new AllProvidersFailed(failures);

  for (let c = 0; c < candidates.length; c++) {
    const cand = candidates[c];
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (opts.deadline !== undefined && now() >= opts.deadline) {
        failures.push({
          provider: cand.id,
          message: "skipped: out of time before the attempt started",
          status: null,
          transient: false,
        });
        return finishOrThrow<T>(failures);
      }
      try {
        const value = await cand.run();
        return {
          value,
          providerUsed: cand.id,
          degraded: c > 0,
          failures,
        };
      } catch (err) {
        const note: FailureNote = {
          provider: cand.id,
          message: errorMessage(err).slice(0, 400),
          status: errorStatus(err),
          transient: isTransient(err),
        };
        failures.push(note);
        if (note.transient && attempt < retries) {
          await sleep(backoffMs(attempt + 1));
          continue;
        }
        const next = candidates[c + 1];
        if (next) opts.onFailover?.(cand.id, next.id, note);
        break;
      }
    }
  }
  throw new AllProvidersFailed(failures);
}

function finishOrThrow<T>(failures: FailureNote[]): FailoverResult<T> {
  throw new AllProvidersFailed(failures);
}

/**
 * What ATLAS says when she had to answer on a different brain. Only Anthropic
 * implements chatWithTools, so a failover turn usually has no hands at all -
 * and answering as though it still did is the dishonest failure, not the
 * outage itself.
 */
export function degradedNote(
  fromId: string,
  toId: string,
  lostTools: boolean
): string {
  const who = `${label(fromId)} wasn't answering, so ${label(toId)} took this one`;
  return lostTools
    ? `(${who} — which means no tools for this reply: nothing remembered, no calendar, no email, no hands on your PC. Ask me again once ${label(fromId)} is back and I can actually do it.)`
    : `(${who}.)`;
}

/**
 * What ATLAS says when NOTHING answered. This is the string that stops a turn
 * from going missing: it is written into the conversation as her reply, so
 * the user message always has an answer next to it, even a bad one.
 */
export function outageNotice(failures: FailureNote[]): string {
  if (!failures.length)
    return "I couldn't reach any of my brains just then, and I don't have a reason to give you. Try me again in a moment.";
  const worst = failures[0];
  const quota = failures.some((f) => isQuotaRefusal(f.message));
  const lines = [
    `I couldn't answer that one — every brain I have refused it.`,
    ``,
    quota
      ? `At least one of them is out of quota rather than just busy, so this won't clear on its own: ${summarise(failures)}.`
      : `Here's what each said: ${summarise(failures)}.`,
    ``,
    `Your message is saved. Ask me again and I'll retry${
      worst.transient ? " — it may well work the second time" : ""
    }.`,
  ];
  return lines.join("\n");
}

function summarise(failures: FailureNote[]): string {
  return failures
    .map(
      (f) =>
        `${label(f.provider)} ${f.status ? `(${f.status}) ` : ""}${f.message
          .replace(/\s+/g, " ")
          .slice(0, 120)}`
    )
    .join("; ");
}

const LABELS: Record<string, string> = {
  anthropic: "Claude",
  openai: "OpenAI",
  xai: "Grok",
  gemini: "Gemini",
  deepseek: "DeepSeek",
  mistral: "Mistral",
  stub: "the keyless stub",
};

export function label(id: string): string {
  return LABELS[id] ?? id;
}
