// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";

(process.env as { NODE_ENV?: string }).NODE_ENV = "test";

let path = "/settings";
vi.mock("next/navigation", () => ({ usePathname: () => path }));

const { act, cleanup, render } = await import("@testing-library/react");
const { default: SettingsChrome } = await import("../settings-chrome");
const { default: OverviewView } = await import("../overview-view");
const { default: VoiceView } = await import("../voice/voice-view");
const { default: BrainsView } = await import("../brains/brains-view");
const { default: KnowledgeView } = await import("../knowledge/knowledge-view");
const { default: MoneyView } = await import("../money/money-view");
const { default: IntegrationsView } = await import("../integrations/integrations-view");
const { default: DevicesView } = await import("../devices/devices-view");
const { default: SecurityView } = await import("../security/security-view");
const { default: AppearanceView } = await import("../appearance/appearance-view");

const OUT = process.env.SETTINGS_PREVIEW_DIR ?? "";
// Taken from the working directory, not from import.meta.url: this file runs
// under jsdom, where import.meta.url is an http URL that node:fs will not
// open. vitest runs with the repo root as cwd.
const STYLES = process.cwd() + "/src/styles/";

/** Synthetic only. No real key, balance, address or case content anywhere. */
const FIXTURES: Record<string, unknown> = {
  "/api/status": {
    providers: [
      { id: "anthropic", available: true },
      { id: "openai", available: true },
      { id: "xai", available: false },
      { id: "gemini", available: true },
      { id: "deepseek", available: false },
      { id: "mistral", available: false },
      { id: "stub", available: true },
    ],
    memory: { memories: 1284, projects: 3, preferences: 47 },
  },
  "/api/agents/token": {
    configured: true,
    ok: true,
    tier: "creator",
    used: 62000,
    limit: 100000,
    remaining: 38000,
    resetsAt: "2026-09-01T00:00:00.000Z",
  },
  "/api/system": {
    detail: {
      el: {
        model: "eleven_v3_conversational",
        voiceId: "synthetic0",
        outputFormat: "pcm_24000",
        inputFormat: "pcm_16000",
        asrProvider: "elevenlabs",
        asrQuality: "high",
        expressive: true,
        phonemeTags: false,
        stability: 0.5,
        similarity: 0.8,
        speed: 1,
        normalisation: "auto",
        speculativeTurn: true,
        turnTimeout: 7,
        turnModel: "multilingual",
        clientEvents: ["audio", "interruption"],
        maxDuration: 900,
        textOnly: false,
        firstMessage: "Morning.",
        eagerness: "eager",
        softTimeout: { timeout_seconds: 0, message: "" },
        keywords: ["Acme", "Orion"],
      },
    },
    env: [
      { key: "ANTHROPIC_API_KEY", what: "the primary brain", critical: true, present: true },
      { key: "OPENAI_API_KEY", what: "realtime voice and Whisper", critical: true, present: true },
      { key: "VAPID_PUBLIC_KEY", what: "web push", critical: false, present: false },
      { key: "HELPER_SECRET", what: "the PC helper bearer", critical: true, present: false },
    ],
  },
  "/api/voicelog?compare=1": {
    engines: [
      { engine: "rt", sessions: 41, turns: 388, ttfa: 940, brevity: 62, unprompted: 3, brain_calls: 96, last_used: null },
      { engine: "el", sessions: 12, turns: 104, ttfa: 2180, brevity: 44, unprompted: 1, brain_calls: 104, last_used: null },
    ],
  },
  "/api/voicelog": {
    events: [
      { stage: "session.open", detail: "engine=rt", at: new Date(Date.now() - 90_000).toISOString() },
      { stage: "turn.first-audio", detail: "912ms", at: new Date(Date.now() - 60_000).toISOString() },
      { stage: "session.close", detail: "clean", at: new Date(Date.now() - 30_000).toISOString() },
    ],
  },
  "/api/google/accounts": {
    accounts: [
      {
        id: 1,
        email: "owner.personal@example.com",
        label: "Personal",
        status: "connected",
        lastSyncedAt: new Date(Date.now() - 3_600_000).toISOString(),
        lastEventCount: 18,
      },
    ],
  },
  "/api/pc": { configured: true, lastSeenSecs: 40 },
  "/api/push": { configured: false, publicKey: null },
  "/api/settings": { values: {} },
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      const body = FIXTURES[String(url)];
      if (body === undefined) return Promise.reject(new Error("no fixture for " + url));
      return Promise.resolve({ ok: true, status: 200, json: async () => body } as Response);
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ROOMS: [string, string, () => React.ReactElement][] = [
  ["Overview", "/settings", () => <OverviewView />],
  ["Voice", "/settings/voice", () => <VoiceView />],
  ["Brains", "/settings/brains", () => <BrainsView />],
  ["Knowledge", "/settings/knowledge", () => <KnowledgeView />],
  ["Money", "/settings/money", () => <MoneyView />],
  ["Integrations", "/settings/integrations", () => <IntegrationsView />],
  ["Devices", "/settings/devices", () => <DevicesView />],
  ["Security", "/settings/security", () => <SecurityView />],
  ["Appearance", "/settings/appearance", () => <AppearanceView />],
];

/**
 * Not a gate — a DARKROOM. It renders every room with plausible synthetic
 * data and writes standalone HTML so the workspace can be looked at in both
 * themes in a real browser. Three defects in this rebuild were found by
 * looking and by no test.
 *
 * It is inert unless SETTINGS_PREVIEW_DIR is set, so a normal suite run does
 * not write files.
 */
describe("preview", () => {
  it("writes standalone HTML when asked, and is inert otherwise", async () => {
    if (!OUT) {
      expect(OUT).toBe("");
      return;
    }
    mkdirSync(OUT, { recursive: true });
    // The app loads globals.css (Tailwind) FIRST, and this workspace's CSS
    // inherits Tailwind's preflight the same way finances.css does — no
    // link underline, no default list marker, no <p> margin. globals.css
    // opens with `@import "tailwindcss"`, which a raw <style> block cannot
    // resolve, so the preflight rules the workspace actually leans on are
    // restated here. Everything else is the real stylesheet, byte for byte.
    const PREFLIGHT = `*,*::before,*::after{box-sizing:border-box;margin:0;padding:0;border:0}
a{color:inherit;text-decoration:inherit}
ol,ul{list-style:none}
button,input,select,textarea{font:inherit;color:inherit;background:none}
button{cursor:pointer}
h1,h2,h3{font-size:inherit;font-weight:inherit}
table{border-collapse:collapse}`;
    const css =
      PREFLIGHT +
      "\n" +
      // shell.css is in the list because the Appearance room mounts
      // components/theme-controls.tsx, whose .seg / .shell-dials styling
      // lives there. Leaving it out would have shown that room unstyled and
      // invited a "fix" to a component that is already correct.
      ["tokens.css", "app.css", "shell.css", "settings.css"]
        .map((f) => readFileSync(STYLES + f, "utf8"))
        .join("\n") +
      // next/font supplies these in the app; the harness has no bundler.
      `\n:root{--font-geist-sans:ui-sans-serif;--font-geist-mono:ui-monospace;--font-reading-serif:ui-serif}`;

    const parts: string[] = [];
    for (const [label, href, mount] of ROOMS) {
      cleanup();
      path = href;
      const { container } = await act(async () =>
        render(<SettingsChrome>{mount()}</SettingsChrome>)
      ) as unknown as { container: HTMLElement };
      parts.push(
        `<div class="preview-room"><p class="preview-tag">${label} — ${href}</p>${container.innerHTML}</div>`
      );
    }

    for (const theme of ["light", "dark"]) {
      writeFileSync(
        `${OUT}/settings-${theme}.html`,
        `<!doctype html><html lang="en" data-theme="${theme}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Settings — ${theme}</title><style>${css}
body{margin:0}
.preview-room{border-top:2px dashed var(--line-strong);}
.preview-tag{position:sticky;top:0;z-index:9;background:var(--surface-5);color:var(--ink);
font:600 11px/2.2 ui-monospace,monospace;letter-spacing:.1em;text-transform:uppercase;padding:0 12px;}
</style></head><body>${parts.join("\n")}</body></html>`,
        "utf8"
      );
    }
    expect(parts).toHaveLength(ROOMS.length);
  });
});
