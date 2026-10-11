import Anthropic from "@anthropic-ai/sdk";
import { recordToolCall, type ToolCall } from "./toolcalls";
import {
  addUsage,
  anthropicSystem,
  cachedMessages,
  cachedTools,
  plainSystem,
  readUsage,
  type TokenUsage,
} from "./cache";
import { SEATS } from "./seats";

/**
 * ATLAS's brain — provider abstraction.
 * Every AI system ATLAS can consult implements Provider. Adding OpenAI or
 * Grok later = one new adapter + an API key. No other code changes.
 */

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ProviderReply {
  content: string;
  provider: string;
  model: string;
  /** a.40: what this reply actually cost, when the provider reports it. */
  usage?: TokenUsage;
}

export type { TokenUsage };

export interface ChatOpts {
  /** override the default 2048 output cap (e.g. bulk consolidation passes) */
  maxTokens?: number;
  /**
   * a.85: "fast" routes this call to ANTHROPIC_FAST_MODEL (Sonnet) instead
   * of the answering model. Only background work sets it - memory
   * extraction, consolidation, transcript summaries, the check brief.
   * Every reply the Owner reads or hears stays on ANTHROPIC_MODEL.
   */
  tier?: "fast";
  /** streaming: called with each text fragment as the model produces it */
  onDelta?: (text: string) => void;
  /** tool loop: called once when the first tool call of a turn begins */
  onToolStart?: (name: string) => void;
}

export interface Provider {
  id: string;
  available(): boolean;
  chat(system: string, turns: ChatTurn[], opts?: ChatOpts): Promise<ProviderReply>;
  /** Agentic chat with tools; providers that don't support it omit this. */
  chatWithTools?(
    system: string,
    turns: ChatTurn[],
    tools: { name: string; description: string; input_schema: Record<string, unknown> }[],
    runTool: (name: string, input: Record<string, unknown>) => Promise<string>,
    opts?: ChatOpts
  ): Promise<ProviderReply & { toolsUsed: string[]; toolCalls: ToolCall[] }>;
}

// ── Anthropic (Claude) — ATLAS's primary brain ────────────────────────
// Env-first with a safe default (restored a.14, the Owner-approved): the env var
// and the code default both say claude-opus-5; env wins, so future model
// moves can ship from the Vercel dashboard with no code deploy.
// a.53: exported so the identity prompt can be BUILT from it. It used to say
// "claude-opus-5" in prose while this line could be overridden from the
// dashboard - so a model change would have left ATLAS confidently naming the
// wrong model, with nothing to catch it.
export const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL ?? "claude-opus-5";
/**
 * a.85 - the fast tier. Opus 5 ($5/$25 per M) was doing memory extraction
 * after EVERY turn, consolidation, and the check brief - jobs that return
 * JSON or a paragraph and do not need the answering model. Sonnet 5 is a
 * fraction of the price and none of this is on the path to the Owner's screen.
 * Env-first like ANTHROPIC_MODEL, so it can move from the dashboard.
 */
export const ANTHROPIC_FAST_MODEL =
  process.env.ANTHROPIC_FAST_MODEL ?? "claude-sonnet-5";
export function modelFor(opts?: ChatOpts): string {
  return opts?.tier === "fast" ? ANTHROPIC_FAST_MODEL : ANTHROPIC_MODEL;
}

/**
 * a.43 - a wall clock on the tool loop.
 *
 * Vercel kills the function at 300s (maxDuration on the chat route). The loop
 * ran up to 8 steps with no time budget at all, and s34 induced a real turn
 * that took 295,478 ms - five seconds under the ceiling. Five seconds the
 * other way and the Owner gets nothing back: no reply, no error, and their own message
 * already committed to the conversation.
 *
 * 210s leaves ~90s of headroom for the last model call and the database
 * writes that follow. A partial answer that says so is worth more than a
 * request that dies silently.
 */
const TOOL_LOOP_BUDGET_MS = 210_000;

/**
 * a.86 - per-call timeouts. No provider call had one: a vendor that accepted
 * the socket and never answered held the turn until Vercel's 300s ceiling,
 * and the failover chain (a.51) never got its chance because nothing threw.
 * 90s for a plain call is generous - the council's slowest seat is measured
 * in tens of seconds - and the Anthropic client gets 180s because a long
 * streamed reply or a big tool step can legitimately run past 90.
 */
export const PROVIDER_TIMEOUT_MS = 90_000;
export const ANTHROPIC_TIMEOUT_MS = 180_000;

/**
 * a.86 - what a tool result may cost the model. 100 kB of calendar JSON is
 * ~25k tokens sent on every remaining step of the loop; the model reads the
 * first screen of it. Source files are the exception: an edit needs the
 * whole file, and the self-edit tools are the only ones that return one.
 */
export const TOOL_RESULT_CAP = 40_000;
export const TOOL_RESULT_CAP_FULL = 100_000;
const FULL_RESULT_TOOLS = new Set(["read_own_file", "pc_files"]);
export function toolResultCap(name: string): number {
  return FULL_RESULT_TOOLS.has(name) ? TOOL_RESULT_CAP_FULL : TOOL_RESULT_CAP;
}
export function clipToolResult(name: string, output: string): string {
  const cap = toolResultCap(name);
  return output.length > cap
    ? output.slice(0, cap) + `\n[… result trimmed from ${output.length} to ${cap} chars]`
    : output;
}

/**
 * a.50 moved the prompt-cache mechanics into ./cache so they could be unit
 * tested without an API key. Re-exported here because atlas.ts, council.ts and
 * agents-bridge.ts have always imported CACHE_SEP and TokenUsage from the
 * provider layer, and a rename is a separate change from a move.
 */
export { CACHE_SEP } from "./cache";

class AnthropicProvider implements Provider {
  id = "anthropic";

  available() {
    return Boolean(process.env.ANTHROPIC_API_KEY);
  }

  async chat(system: string, turns: ChatTurn[], opts?: ChatOpts): Promise<ProviderReply> {
    const client = new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY,
      timeout: ANTHROPIC_TIMEOUT_MS,
    });
    const model = modelFor(opts);
    const params = {
      model,
      max_tokens: opts?.maxTokens ?? 2048,
      system: anthropicSystem(system),
      // Break on the turn BEFORE the newest one. The newest carries this
      // turn's recall block and is unique to it, so an entry written there
      // would never be read; the one before it is exactly the prefix the
      // next turn opens with.
      messages: cachedMessages(
        turns.map((t) => ({ role: t.role, content: t.content })),
        turns.length - 2
      ),
    };
    const onDelta = opts?.onDelta;
    let res: Anthropic.Message;
    if (onDelta) {
      const stream = client.messages.stream(params);
      stream.on("text", (t) => onDelta(t));
      res = await stream.finalMessage();
    } else {
      res = await client.messages.create(params);
    }
    const content = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n");
    return {
      content,
      provider: this.id,
      model,
      usage: readUsage(res),
    };
  }

  async chatWithTools(
    system: string,
    turns: ChatTurn[],
    tools: { name: string; description: string; input_schema: Record<string, unknown> }[],
    runTool: (name: string, input: Record<string, unknown>) => Promise<string>,
    opts?: ChatOpts
  ): Promise<ProviderReply & { toolsUsed: string[]; toolCalls: ToolCall[] }> {
    const client = new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY,
      timeout: ANTHROPIC_TIMEOUT_MS,
    });
    const messages: Anthropic.MessageParam[] = turns.map((t) => ({
      role: t.role,
      content: t.content,
    }));
    const toolsUsed: string[] = [];
    // a.86: every call, with its input and a gist of its result, so the
    // chat can show what she touched (src/lib/toolcalls.ts).
    const toolCalls: ToolCall[] = [];
    const usage: TokenUsage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    let finalText = "";
    const startedAt = Date.now();
    let ranOutOfTime = false;

    const onDelta = opts?.onDelta;
    for (let step = 0; step < 8; step++) {
      // a.43: check the clock before spending another model call. Step 0 is
      // never skipped - a turn that answers nothing is worse than a slow one.
      if (step > 0 && Date.now() - startedAt > TOOL_LOOP_BUDGET_MS) {
        ranOutOfTime = true;
        console.warn(
          "[toolloop] budget exhausted after " +
            step +
            " steps, " +
            Math.round((Date.now() - startedAt) / 1000) +
            "s, tools: " +
            toolsUsed.join(",")
        );
        break;
      }
      // Step 0 breaks before the newest turn (see chat() above). Every step
      // after that breaks on the tail, so step N+1 reads steps 1..N from the
      // cache instead of re-sending every tool result it has already paid for.
      const sent = cachedMessages(
        messages,
        step === 0 ? messages.length - 2 : messages.length - 1
      );
      let res: Anthropic.Message;
      if (onDelta) {
        const stream = client.messages.stream({
          model: ANTHROPIC_MODEL,
          max_tokens: 8192,
          system: anthropicSystem(system),
          messages: sent,
          tools: cachedTools(tools),
        });
        let firstText = true;
        stream.on("text", (t) => {
          if (firstText && finalText) onDelta("\n\n");
          firstText = false;
          onDelta(t);
        });
        res = await stream.finalMessage();
      } else {
        res = await client.messages.create({
          model: ANTHROPIC_MODEL,
          max_tokens: 8192,
          system: anthropicSystem(system),
          messages: sent,
          tools: cachedTools(tools),
        });
      }
      addUsage(usage, res);
      const textParts = res.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text);
      if (textParts.length)
        finalText = finalText
          ? `${finalText}\n\n${textParts.join("\n")}`
          : textParts.join("\n");

      if (res.stop_reason !== "tool_use") break;

      messages.push({ role: "assistant", content: res.content });
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const block of res.content) {
        if (block.type !== "tool_use") continue;
        if (!toolsUsed.length) opts?.onToolStart?.(block.name);
        toolsUsed.push(block.name);
        const input = (block.input ?? {}) as Record<string, unknown>;
        const t0 = Date.now();
        let output: string;
        try {
          output = await runTool(block.name, input);
        } catch (err) {
          output = JSON.stringify({
            error: err instanceof Error ? err.message : "tool crashed",
          });
        }
        toolCalls.push(recordToolCall(block.name, input, output, Date.now() - t0));
        results.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: clipToolResult(block.name, output),
        });
      }
      messages.push({ role: "user", content: results });
    }

    return {
      content: ranOutOfTime
        ? (finalText ? finalText + "\n\n" : "") +
          "That one ran long - I stopped after " +
          toolsUsed.length +
          " tool steps and about " +
          Math.round((Date.now() - startedAt) / 1000) +
          " seconds rather than let the request die on you. Ask me again and I will pick it up."
        : finalText || "(ATLAS finished tool work without a final message)",
      provider: this.id,
      model: ANTHROPIC_MODEL,
      toolsUsed,
      toolCalls,
      usage,
    };
  }
}

// ── OpenAI-compatible adapter (OpenAI + xAI share this wire format) ─
class OpenAICompatProvider implements Provider {
  constructor(
    public id: string,
    private baseUrl: string,
    private keyEnv: string,
    private model: string
  ) {}

  available() {
    return Boolean(process.env[this.keyEnv]);
  }

  async chat(system: string, turns: ChatTurn[], opts?: ChatOpts): Promise<ProviderReply> {
    const want = opts?.maxTokens ?? 2048;
    const isOpenAi = this.id === "openai";
    const send = (extra: Record<string, unknown>, cap: number) =>
      fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env[this.keyEnv]}`,
        },
        body: JSON.stringify({
          model: this.model,
          // OpenAI renamed the cap; most compatible APIs (xAI, DeepSeek,
          // Mistral) still take max_tokens — and Mistral rejects unknown keys.
          ...(isOpenAi ? { max_completion_tokens: cap } : { max_tokens: cap }),
          ...extra,
          messages: [
            { role: "system", content: plainSystem(system) },
            ...turns.map((t) => ({ role: t.role, content: t.content })),
          ],
        }),
      });
    // OpenAI's current models are REASONING models: hidden thinking is paid out
    // of the SAME cap as the reply. On 2026-10-11 the council's 1,024-token
    // round-one budget was spent entirely on thought and the call came back
    // 200 with finish_reason "length" and an empty string, which the council
    // recorded as a seat that "answered" with nothing. Same trap the Gemini
    // adapter below documents. So: ask for no hidden reasoning first; if the
    // model rejects that setting, retry plainly with room to think AND answer.
    let res = await send(isOpenAi ? { reasoning_effort: "none" } : {}, want);
    if (isOpenAi && res.status === 400) res = await send({}, Math.max(want, 4096));
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`${this.id} API ${res.status}: ${body.slice(0, 300)}`);
    }
    const data = await res.json();
    const content: string = data.choices?.[0]?.message?.content ?? "";
    // Never return an empty string silently: an honest failure beats a quiet seat.
    if (isOpenAi && !content.trim())
      throw new Error(
        `openai returned no text (finish_reason ${data.choices?.[0]?.finish_reason ?? "?"}); ` +
          "the token budget was likely spent on reasoning"
      );
    return { content, provider: this.id, model: this.model };
  }
}

// ── Gemini (Google) — native REST API ───────────────────────────────
class GeminiProvider implements Provider {
  id = "gemini";
  // flash tracks the newest fast model. The line that used to sit here said
  // it "has real free-tier quota" - true when it was written, false from the
  // moment the free tier ran out in s39 and false again when the project
  // moved to paid Tier 1 on 2026-08-21. A fact with a shelf life, stated as
  // if it had none. Billing posture belongs in the console, not in a comment.
  private model = process.env.GEMINI_MODEL ?? "gemini-flash-latest";

  available() {
    return Boolean(process.env.GEMINI_API_KEY);
  }

  async chat(system: string, turns: ChatTurn[], opts?: ChatOpts): Promise<ProviderReply> {
    // a.30 - gemini-flash-latest is a THINKING model, and reasoning tokens
    // come out of the SAME budget as the reply. A small maxTokens is spent
    // entirely on thought, and the response returns 200 with finishReason
    // MAX_TOKENS and no parts at all: a successful HTTP call carrying an
    // empty string. That is the said:"" at 641ms the deep check kept
    // recording while the providers gate passed it, because the gate only
    // checked that the call returned. The gate pings with maxTokens 8,
    // which is why gemini and only gemini failed it.
    //
    // Two halves to the fix. Give it room to think AND answer, and never
    // return an empty string silently - an honest throw is worth more than
    // a quiet seat at the council table.
    const want = opts?.maxTokens ?? 2048;
    const send = (noThinking: boolean) =>
      fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`,
        {
          method: "POST",
          signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": process.env.GEMINI_API_KEY ?? "",
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: plainSystem(system) }] },
            contents: turns.map((t) => ({
              role: t.role === "assistant" ? "model" : "user",
              parts: [{ text: t.content }],
            })),
            generationConfig: {
              maxOutputTokens: Math.max(want, 512),
              ...(noThinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
            },
          }),
        }
      );
    // thinkingConfig is not accepted by every model in this family, so it
    // is tried first and dropped on a 400 - the same degrade-do-not-break
    // shape the realtime token mint uses.
    let res = await send(true);
    if (res.status === 400) res = await send(false);
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`gemini API ${res.status}: ${body.slice(0, 300)}`);
    }
    const data = await res.json();
    const parts = (data.candidates?.[0]?.content?.parts ?? []) as Array<{
      text?: string;
      thought?: boolean;
    }>;
    const content: string = parts
      .filter((p) => p.thought !== true)
      .map((p) => p.text ?? "")
      .join("");
    if (!content.trim()) {
      const why =
        data.candidates?.[0]?.finishReason ??
        data.promptFeedback?.blockReason ??
        "no content returned";
      throw new Error(`gemini returned no content (${why})`);
    }
    return { content, provider: this.id, model: this.model };
  }
}

// ── Stub — keyless mode so ATLAS works before any API key exists ──────
class StubProvider implements Provider {
  id = "stub";

  available() {
    return true;
  }

  async chat(system: string, turns: ChatTurn[]): Promise<ProviderReply> {
    const last = turns[turns.length - 1]?.content ?? "";
    const contextPreview = plainSystem(system)
      .split("\n")
      .filter((l) => l.startsWith("- "))
      .slice(0, 6)
      .join("\n");
    const content = [
      `**[ATLAS — stub mode: no API key configured yet]**`,
      ``,
      `I heard you say: "${last.slice(0, 300)}"`,
      ``,
      `Once an Anthropic API key is added to \`.env.local\` (ANTHROPIC_API_KEY), I'll answer for real. My memory retrieval is already live — here's a sample of the context I pulled for this message:`,
      ``,
      contextPreview || `(no stored context matched)`,
    ].join("\n");
    return { content, provider: this.id, model: "stub" };
  }
}

// ── Registry ────────────────────────────────────────────────────────
// a.114: built from the roster in ./seats.ts, in roster order, so the council,
// Settings → Brains, the money tab and the System page all describe the same
// list. Anthropic and Gemini keep their own adapters (their own wire formats);
// every other seat speaks the OpenAI chat-completions shape and needs only a
// base URL, a key variable and a model. Env wins over the roster default for
// both the URL and the model, so a seat can move without a deploy.
const providers: Provider[] = SEATS.map((s) => {
  if (s.id === "anthropic") return new AnthropicProvider();
  if (s.id === "gemini") return new GeminiProvider();
  return new OpenAICompatProvider(
    s.id,
    (s.baseUrlEnv && process.env[s.baseUrlEnv]) || s.baseUrl || "",
    s.keyEnv,
    process.env[s.modelEnv] ?? s.defaultModel
  );
});

const stub = new StubProvider();

/** Pick the requested provider if available, else first available, else stub. */
export function getProvider(preferred?: string): Provider {
  if (preferred) {
    const p = providers.find((p) => p.id === preferred && p.available());
    if (p) return p;
  }
  return providers.find((p) => p.available()) ?? stub;
}

/** All providers with a live API key. */
export function availableProviders(): Provider[] {
  return providers.filter((p) => p.available());
}

export function providerStatus(): { id: string; available: boolean }[] {
  return [...providers.map((p) => ({ id: p.id, available: p.available() })), { id: "stub", available: true }];
}
