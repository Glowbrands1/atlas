import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getProvider } from "../providers";

/**
 * OpenAI's current models are reasoning models: hidden thinking is paid out of
 * the same cap as the reply. On 2026-10-11 the council's 1,024-token round-one
 * budget went entirely on thought, the call came back 200 with finish_reason
 * "length" and an empty string, and the council recorded a seat that "answered"
 * with nothing. These tests pin the three behaviours that stop that: ask for no
 * hidden reasoning, retry plainly if the model refuses that setting, and never
 * hand back an empty string as if it were an answer.
 */

interface Sent {
  url: string;
  body: Record<string, unknown>;
}

function stubFetch(replies: Array<{ status: number; json: unknown }>): Sent[] {
  const sent: Sent[] = [];
  let i = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { body: string }) => {
      sent.push({ url, body: JSON.parse(init.body) });
      const r = replies[Math.min(i++, replies.length - 1)];
      return {
        ok: r.status >= 200 && r.status < 300,
        status: r.status,
        json: async () => r.json,
        text: async () => JSON.stringify(r.json),
      };
    })
  );
  return sent;
}

const ok = (content: string, finish = "stop") => ({
  status: 200,
  json: { choices: [{ message: { content }, finish_reason: finish }] },
});

const KEYS = ["OPENAI_API_KEY", "XAI_API_KEY"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  process.env.OPENAI_API_KEY = "k";
  process.env.XAI_API_KEY = "k";
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of KEYS)
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
});

const turns = [{ role: "user" as const, content: "Should we hire now?" }];

describe("the OpenAI seat", () => {
  it("asks for no hidden reasoning and passes the cap straight through", async () => {
    const sent = stubFetch([ok("Hire later.")]);
    const r = await getProvider("openai").chat("sys", turns, { maxTokens: 1024 });
    expect(r.content).toBe("Hire later.");
    expect(sent).toHaveLength(1);
    expect(sent[0].body.reasoning_effort).toBe("none");
    expect(sent[0].body.max_completion_tokens).toBe(1024);
    expect(sent[0].body.max_tokens).toBeUndefined();
  });

  it("retries plainly, with room to think and answer, when the model rejects the setting", async () => {
    const sent = stubFetch([
      { status: 400, json: { error: { message: "reasoning_effort not supported" } } },
      ok("A real answer."),
    ]);
    const r = await getProvider("openai").chat("sys", turns, { maxTokens: 1024 });
    expect(r.content).toBe("A real answer.");
    expect(sent).toHaveLength(2);
    expect(sent[1].body.reasoning_effort).toBeUndefined();
    expect(Number(sent[1].body.max_completion_tokens)).toBeGreaterThanOrEqual(4096);
  });

  it("never returns an empty string silently", async () => {
    stubFetch([ok("", "length")]);
    await expect(
      getProvider("openai").chat("sys", turns, { maxTokens: 1024 })
    ).rejects.toThrow(/no text/);
  });

  it("does not change any other provider", async () => {
    const sent = stubFetch([ok("")]);
    const r = await getProvider("xai").chat("sys", turns, { maxTokens: 512 });
    expect(r.content).toBe("");
    expect(sent[0].body.reasoning_effort).toBeUndefined();
    expect(sent[0].body.max_tokens).toBe(512);
    expect(sent[0].body.max_completion_tokens).toBeUndefined();
  });
});
