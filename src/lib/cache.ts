import Anthropic from "@anthropic-ai/sdk";

/**
 * Prompt-cache mechanics.
 *
 * a.50 lifted these out of providers.ts unchanged. They were the most
 * consequential logic in the file and the least reachable: exercising them
 * meant standing up a provider and spending a real API call, so nothing ever
 * did. Here they are pure functions over plain data, and
 * `__tests__/cache.test.ts` pins the exact behaviour a.40 shipped.
 *
 * Anthropic caches a strict PREFIX of the request, in canonical order:
 * tools -> system -> messages. A breakpoint anywhere makes everything before
 * it reusable, and only if that prefix is byte-identical next time.
 */

/**
 * atlas.ts joins the static identity and the per-turn context with this
 * separator. Anthropic marks the static half cache_control so the big prefix
 * (tools + identity) is cached between turns; every other provider gets a
 * plain joined string.
 */
export const CACHE_SEP = "\n<<CACHE-BREAK>>\n";

/**
 * Token accounting for one reply. `cacheRead` is the cheap path (a tenth of
 * the input price); `cacheWrite` is the 1.25x premium paid once to put a
 * prefix into the cache. Reading these three against each other is the only
 * honest way to tell whether caching is actually working - s33 had to go to
 * the Anthropic console to find out that 68% of input was arriving uncached.
 */
export interface TokenUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

/** Every non-Anthropic provider gets the two halves joined back together. */
export function plainSystem(system: string): string {
  return system.split(CACHE_SEP).join("\n\n");
}

/**
 * Split the system prompt at CACHE_SEP and mark the static half cacheable.
 * No separator means nothing is known to be stable, so nothing is marked.
 */
export function anthropicSystem(
  system: string
): string | Anthropic.TextBlockParam[] {
  const i = system.indexOf(CACHE_SEP);
  if (i < 0) return system;
  const blocks: Anthropic.TextBlockParam[] = [
    {
      type: "text",
      text: system.slice(0, i),
      cache_control: { type: "ephemeral" },
    },
  ];
  const rest = system.slice(i + CACHE_SEP.length);
  if (rest.trim()) blocks.push({ type: "text", text: rest });
  return blocks;
}

/** A breakpoint on the LAST tool caches the whole tool block behind it. */
export function cachedTools(
  tools: {
    name: string;
    description: string;
    input_schema: Record<string, unknown>;
  }[]
): Anthropic.Tool[] {
  return tools.map((t, i) =>
    i === tools.length - 1
      ? ({
          ...t,
          cache_control: { type: "ephemeral" },
        } as unknown as Anthropic.Tool)
      : (t as unknown as Anthropic.Tool)
  );
}

/**
 * A breakpoint on a MESSAGE makes the conversation up to that point reusable.
 * It only works if everything before it is byte-identical next time, which is
 * why a.40 also moved the per-turn recall block out of the system prompt and
 * onto the newest user turn (see atlas.ts and agents-bridge.ts).
 */
export function markCache(msg: Anthropic.MessageParam): Anthropic.MessageParam {
  const blocks =
    typeof msg.content === "string"
      ? msg.content.trim()
        ? [{ type: "text" as const, text: msg.content }]
        : []
      : msg.content.slice();
  // An empty content block is a 400 from the API, and an empty message is
  // nothing worth caching anyway. Leave it exactly as it was.
  if (!blocks.length) return msg;
  blocks[blocks.length - 1] = {
    ...(blocks[blocks.length - 1] as object),
    cache_control: { type: "ephemeral" },
  } as (typeof blocks)[number];
  return { ...msg, content: blocks } as Anthropic.MessageParam;
}

/**
 * A copy of `messages` carrying one cache breakpoint at `idx`. Out-of-range is
 * a deliberate no-op: a one-message conversation has no prefix worth keeping,
 * and silently doing nothing is better than throwing inside a live voice turn.
 */
export function cachedMessages(
  messages: Anthropic.MessageParam[],
  idx: number
): Anthropic.MessageParam[] {
  if (idx < 0 || idx >= messages.length) return messages;
  const out = messages.slice();
  out[idx] = markCache(out[idx]);
  return out;
}

export function readUsage(res: Anthropic.Message): TokenUsage {
  const u = res.usage as unknown as Record<string, number | undefined>;
  return {
    input: u?.input_tokens ?? 0,
    cacheRead: u?.cache_read_input_tokens ?? 0,
    cacheWrite: u?.cache_creation_input_tokens ?? 0,
    output: u?.output_tokens ?? 0,
  };
}

/** A tool turn is several API calls; the cost of the turn is their sum. */
export function addUsage(total: TokenUsage, res: Anthropic.Message): void {
  const u = readUsage(res);
  total.input += u.input;
  total.cacheRead += u.cacheRead;
  total.cacheWrite += u.cacheWrite;
  total.output += u.output;
}
