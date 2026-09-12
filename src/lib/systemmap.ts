/**
 * The map of what ATLAS is made of (v0.9 alpha.22, s26, the Owner's ask).
 *
 * the Owner wanted to see the entire makeup of ATLAS in one place - files, outside
 * engines, models, stores, guards - laid out the way an engineering org
 * draws a system: boxes, connected, clickable.
 *
 * This file is the curated half: the shape and the meaning, hand-written so
 * a node can say WHY it exists rather than just that a file is on disk.
 * /api/system fills in the live half (is it up, what does it cost, how many
 * rows, which build) and hands both to the /system page.
 *
 * Keep it honest: if something is removed from the codebase, remove it here.
 * A map that lies is worse than no map.
 */

export type NodeKind =
  | "root"
  | "group"
  | "service"
  | "model"
  | "store"
  | "page"
  | "route"
  | "lib"
  | "guard"
  | "device";

export interface MapNode {
  id: string;
  parent: string | null;
  label: string;
  kind: NodeKind;
  /** One or two sentences in plain English. Shown in the detail panel. */
  detail: string;
  /** Repo paths this node is actually made of. */
  files?: string[];
  /** Where it lives if it is not ATLAS's own code. */
  external?: string;
  /** Key into the live payload from /api/system, when the node has a state. */
  live?: string;
  /** What it costs, when that is a fixed fact rather than something metered. */
  cost?: string;
  /** Unit economics, in words, when the node has its own. */
  pricing?: string[];
  /** Key into TOKEN_PRICES in src/lib/pricing.ts, for the brains. */
  priceKey?: string;
  /** Key into the live payload for a balance or quota reading. */
  balance?: string;
  /** The settings and constants this node is actually built on. */
  facts?: string[];
  /** Environment variables it needs, by name. Never values. */
  env?: string[];
  /** API routes it serves or calls. */
  routes?: string[];
}

/** Relationships that do not follow the tree - drawn as dashed links. */
export interface MapLink {
  from: string;
  to: string;
  label: string;
}

const N = (n: MapNode): MapNode => n;

const RAW: MapNode[] = [
  N({ id: "atlas", parent: null, label: "A.T.L.A.S.", kind: "root", detail: "Autonomous Task & Life Administration System. One hub for the Owner's projects, calendar, mail, memory and voice - hosted, device-independent, single-user.", live: "version" }),

  // ── Interface ───────────────────────────────────────────────────
  N({ id: "ui", parent: "atlas", label: "Interface", kind: "group", detail: "The body. A Next.js app on Vercel, dark, installable as a PWA, with a Voice tab that wears the Presence face (a.123: the corner orb retired).", files: ["src/app", "src/components"] }),
  N({ id: "ui.shell", parent: "ui", label: "Shell + nav", kind: "lib", detail: "Sidebar, mobile tab bar, the status dot, and the keyboard handling that keeps iOS from dragging the layout around.", files: ["src/components/shell.tsx"] }),
  N({ id: "ui.kit", parent: "ui", label: "UI kit", kind: "lib", detail: "Cards, pills, headers, bars and the two fetch helpers every page uses instead of its own copy.", files: ["src/components/ui.tsx", "src/components/icons.tsx", "src/app/globals.css"] }),
  N({ id: "ui.chat", parent: "ui", label: "Chat", kind: "page", detail: "The main conversation, streaming, with the composer and dictation into it.", files: ["src/app/(hub)/page.tsx"] }),
  N({ id: "ui.voice", parent: "ui", label: "Voice", kind: "page", detail: "Face to face: the Presence orb full-page, OpenAI realtime or ElevenLabs underneath, optional Hey ATLAS wake word via the browser's speech recognition.", files: ["src/app/(hub)/voice/page.tsx", "src/app/(hub)/voice/presence-scene.ts"] }),
  N({ id: "ui.today", parent: "ui", label: "Today", kind: "page", detail: "The morning brief surface: what is on, what is owed, what changed.", files: ["src/app/(hub)/today/page.tsx"] }),
  N({ id: "ui.cal", parent: "ui", label: "Calendar", kind: "page", detail: "Both Google accounts merged into one view, with write-side event creation.", files: ["src/app/(hub)/calendar/page.tsx"] }),
  N({ id: "ui.proj", parent: "ui", label: "Projects", kind: "page", detail: "Acme, Orion and anything else with a status and a running log.", files: ["src/app/(hub)/projects/page.tsx"] }),
  N({ id: "ui.msg", parent: "ui", label: "Messages", kind: "page", detail: "Inbox triage and the outbox approval gate - nothing leaves without the Owner.", files: ["src/app/(hub)/messages/page.tsx"] }),
  N({ id: "ui.ledger", parent: "ui", label: "Ledger", kind: "page", detail: "What the Owner decided, and when - search over every extracted decision, and chair mode: the council's chair reads the matching records and tells the story with sources.", files: ["src/app/(hub)/ledger/page.tsx", "src/lib/ledger.ts", "src/app/api/admin/ledger/route.ts"] }),
  N({ id: "ui.mem", parent: "ui", label: "Memory", kind: "page", detail: "Everything ATLAS has learned, searchable, with importance and source.", files: ["src/app/(hub)/memory/page.tsx"], live: "memories" }),
  N({ id: "ui.learn", parent: "ui", label: "Learning", kind: "page", detail: "The council, the self-proposals, and what ATLAS thinks she should become next.", files: ["src/app/(hub)/learning/page.tsx"] }),
  N({ id: "ui.auto", parent: "ui", label: "Automations", kind: "page", detail: "Scheduled prompts and the nightly pulse.", files: ["src/app/(hub)/automations/page.tsx"] }),
  N({ id: "ui.set", parent: "ui", label: "Settings", kind: "page", detail: "Every dial in one place: engines, brains, money, knowledge, security.", files: ["src/app/(hub)/settings/page.tsx"] }),
  N({ id: "ui.sys", parent: "ui", label: "System", kind: "page", detail: "This map.", files: ["src/app/(hub)/system/page.tsx", "src/lib/systemmap.ts"] }),
  N({ id: "ui.pwa", parent: "ui", label: "PWA + Siri", kind: "lib", detail: "Home-screen install, service worker for push, and the Shortcuts hook so 'Hey Siri, Atlas' opens her.", files: ["public/sw.js", "public/manifest.webmanifest"] }),

  // ── Brain ───────────────────────────────────────────────────────
  N({ id: "brain", parent: "atlas", label: "Brain", kind: "group", detail: "Every AI ATLAS can think with, behind one interface. Adding another is an adapter and a key.", files: ["src/lib/providers.ts", "src/lib/atlas.ts"] }),
  N({ id: "brain.claude", parent: "brain", label: "Claude", kind: "model", detail: "Anthropic. ATLAS's primary brain: persona, memory, tools, and every ElevenLabs voice turn. Prompt caching keeps the big static prefix warm between turns.", external: "https://console.anthropic.com", live: "provider.anthropic", cost: "metered per token" }),
  N({ id: "brain.openai", parent: "brain", label: "OpenAI", kind: "model", detail: "Council seat, and the account behind realtime voice, Whisper dictation and TTS - which is why a zero balance here is felt in three places.", external: "https://platform.openai.com", live: "provider.openai", cost: "metered per token" }),
  N({ id: "brain.xai", parent: "brain", label: "Grok (xAI)", kind: "model", detail: "Council seat.", external: "https://x.ai", live: "provider.xai", cost: "metered per token" }),
  N({ id: "brain.gemini", parent: "brain", label: "Gemini", kind: "model", detail: "Council seat.", external: "https://aistudio.google.com", live: "provider.gemini", cost: "metered per token" }),
  N({ id: "brain.deepseek", parent: "brain", label: "DeepSeek", kind: "model", detail: "Council seat.", external: "https://platform.deepseek.com", live: "provider.deepseek", cost: "metered per token" }),
  N({ id: "brain.mistral", parent: "brain", label: "Mistral", kind: "model", detail: "Council seat.", external: "https://console.mistral.ai", live: "provider.mistral", cost: "metered per token" }),
  N({ id: "brain.groq", parent: "brain", label: "Groq", kind: "model", detail: "Council seat. Meta's open Llama, served fast. Free plan.", external: "https://console.groq.com", live: "provider.groq", cost: "free plan; metered above it" }),
  N({ id: "brain.cerebras", parent: "brain", label: "Cerebras", kind: "model", detail: "Council seat. Alibaba's open Qwen on wafer-scale chips. Free trial tier.", external: "https://cloud.cerebras.ai", live: "provider.cerebras", cost: "free trial; metered above it" }),
  N({ id: "brain.openrouter", parent: "brain", label: "OpenRouter", kind: "model", detail: "Council seat that can be any model. Free model by default.", external: "https://openrouter.ai", live: "provider.openrouter", cost: "free model by default" }),
  N({ id: "brain.perplexity", parent: "brain", label: "Perplexity", kind: "model", detail: "Council seat. The only one that searches the live web before it answers.", external: "https://www.perplexity.ai/settings/api", live: "provider.perplexity", cost: "metered per token plus a per-request fee" }),
  N({ id: "brain.stub", parent: "brain", label: "Stub", kind: "model", detail: "Keyless fallback so ATLAS still answers when every provider is down.", live: "provider.stub", cost: "free" }),
  N({ id: "brain.council", parent: "brain", label: "Council", kind: "lib", detail: "Puts a question to several brains at once and synthesises the answers. Activates when more than one is online.", files: ["src/lib/council.ts", "src/app/api/council/route.ts"] }),
  N({ id: "brain.tools", parent: "brain", label: "Tool registry", kind: "lib", detail: "Everything ATLAS can actually do - calendar, mail, memory, projects, the PC. Both voice engines reach the same registry.", files: ["src/lib/tools.ts"] }),

  // ── Voice ───────────────────────────────────────────────────────
  N({ id: "voice", parent: "atlas", label: "Voice", kind: "group", detail: "Two complete speech-to-speech engines and one fallback pipeline, driven from the Voice page since a.123. The engine question is the open one.", files: ["src/app/(hub)/voice/page.tsx", "src/lib/realtime.ts", "src/lib/agents.ts"] }),
  N({ id: "voice.el", parent: "voice", label: "ElevenLabs agent", kind: "service", detail: "Her voice. A private ElevenLabs agent over WebSocket: the accent lives in the designed voice, not in a prompt, and every turn is routed back through Claude.", files: ["src/lib/agents.ts", "src/app/api/agents/setup/route.ts", "src/app/api/agents/token/route.ts"], external: "https://elevenlabs.io/app/agents", live: "el", cost: "$22/mo Creator" }),
  N({ id: "voice.el.voice", parent: "voice.el", label: "The voice itself", kind: "service", detail: "A Voice Design creation, not a clone of anyone - which is what keeps the likeness question clear. Model, stability, similarity and speed are all tunable from Settings without a deploy.", live: "elVoice" }),
  N({ id: "voice.el.asr", parent: "voice.el", label: "Scribe (hearing)", kind: "service", detail: "ElevenLabs realtime speech recognition. Uplink stays 16 kHz on purpose: Scribe is trained there, so a wider mic buys nothing but data.", live: "elAsr" }),
  N({ id: "voice.el.bridge", parent: "voice.el", label: "Custom-LLM bridge", kind: "route", detail: "An OpenAI-shaped endpoint that ElevenLabs calls as its model. It is how her persona, memory and tools stay in Claude no matter which voice speaks.", files: ["src/lib/agents-bridge.ts", "src/app/api/agents/llm/route.ts"] }),
  N({ id: "voice.rt", parent: "voice", label: "OpenAI realtime", kind: "service", detail: "The built-in engine. Answers for herself and calls the Claude brain only when she needs the Owner's world - fast, but she can answer from thin air.", files: ["src/lib/realtime.ts", "src/app/api/realtime/token/route.ts"], live: "rt", cost: "metered, no monthly floor" }),
  N({ id: "voice.pipe", parent: "voice", label: "Fallback pipeline", kind: "lib", detail: "The pre-realtime path: microphone, voice activity detection, Whisper transcription, spoken filler, TTS. Still there when both realtime engines fail.", files: ["src/app/api/transcribe/route.ts", "src/app/api/tts/route.ts"] }),
  N({ id: "voice.metrics", parent: "voice", label: "Metrics + log", kind: "store", detail: "Time to first word, brevity, brain calls and every voice event - durable now, so a call that dies can still be explained afterwards.", files: ["src/app/api/voicelog/route.ts"], live: "voiceSessions" }),

  // ── Memory ──────────────────────────────────────────────────────
  N({ id: "mem", parent: "atlas", label: "Memory", kind: "group", detail: "What ATLAS knows and how she finds it again.", files: ["src/lib/memory.ts", "src/lib/retrieval.ts"] }),
  N({ id: "mem.db", parent: "mem", label: "Neon Postgres", kind: "store", detail: "The single database. Serverless, free tier, connected through postgres-js with a pool of five.", external: "https://console.neon.tech", live: "db", cost: "free tier" }),
  N({ id: "mem.memories", parent: "mem.db", label: "memories", kind: "store", detail: "Facts ATLAS has learned about the Owner, with source, category and importance.", live: "table.memories" }),
  N({ id: "mem.conv", parent: "mem.db", label: "conversations + messages", kind: "store", detail: "Every exchange, typed or spoken, in one place. a.30 added kind/engine/external_id rather than a second store.", live: "table.messages" }),
  N({ id: "mem.events", parent: "mem.db", label: "schedule_events", kind: "store", detail: "The merged calendar, synced from both Google accounts.", live: "table.schedule_events" }),
  N({ id: "mem.proj", parent: "mem.db", label: "projects + entries", kind: "store", detail: "Acme, Orion and their running logs.", live: "table.projects" }),
  N({ id: "mem.pref", parent: "mem.db", label: "preferences", kind: "store", detail: "How the Owner wants things done - tone, defaults, standing rules.", live: "table.preferences" }),
  N({ id: "mem.voice", parent: "mem.db", label: "voice_sessions + events", kind: "store", detail: "The bake-off evidence and the durable voice log.", live: "table.voice_sessions" }),
  N({ id: "mem.retr", parent: "mem", label: "Retrieval", kind: "lib", detail: "Full-text search over memories and project entries, plus embeddings, plus recency - assembled into the system context on every turn.", files: ["src/lib/retrieval.ts", "src/lib/embeddings.ts"] }),
  N({ id: "mem.reflect", parent: "mem", label: "Reflection", kind: "route", detail: "The nightly pass that extracts new memories and consolidates duplicates. Runs at 3am Central. Reads spoken conversations as well as typed ones since a.31 - the gate for that was the duplicate count, which went to zero the same day.", files: ["src/app/api/reflect/route.ts", "src/lib/learning.ts"] }),

  // ── Hands ───────────────────────────────────────────────────────
  N({ id: "hands", parent: "atlas", label: "Hands", kind: "group", detail: "The parts of the world ATLAS can reach into rather than only talk about." }),
  N({ id: "hands.gcal", parent: "hands", label: "Google Calendar", kind: "service", detail: "Two accounts, all their calendars including shared ones, read and write. Polled every 60 seconds.", files: ["src/lib/google.ts", "src/lib/calendar-sync.ts", "src/lib/calendar-write.ts"], external: "https://calendar.google.com", live: "google", cost: "free" }),
  N({ id: "hands.gmail", parent: "hands", label: "Gmail", kind: "service", detail: "Inbox triage and sending, through the same OAuth connection - no app passwords.", files: ["src/lib/messaging.ts"], external: "https://mail.google.com", live: "google", cost: "free" }),
  N({ id: "hands.outbox", parent: "hands", label: "Outbox gate", kind: "guard", detail: "Anything ATLAS wants to send waits for the Owner's approval first. Non-negotiable.", files: ["src/app/api/outbox/route.ts"] }),
  N({ id: "hands.pc", parent: "hands", label: "PC helper", kind: "device", detail: "An outbound-only daemon on the Owner's PC with its own bearer secret: read files, drive the browser, write to the desktop. Built and smoke-tested; not yet installed.", files: ["src/lib/helper.ts"], live: "helper", cost: "free" }),
  N({ id: "hands.push", parent: "hands", label: "Push", kind: "service", detail: "Web push to the Owner's devices for digests and anything time-sensitive.", files: ["src/lib/push.ts", "src/app/api/push/route.ts"], live: "push", cost: "free" }),
  N({ id: "hands.pulse", parent: "hands", label: "Pulse", kind: "route", detail: "The daily automation runner - scheduled prompts, digests, whatever the Owner has standing. ~6am Central.", files: ["src/app/api/pulse/route.ts"] }),
  N({ id: "hands.watch", parent: "hands", label: "Watch", kind: "route", detail: "Craft intelligence: ~30 design sources (galleries, motion, type, architecture), collected weekly by the pulse - title, link, thumbnail and one line on why each is worth stealing. a.99: the council writes a weekly digest over the collected items (thumbnails read by the fast tier's vision first), shown at /watch and emailed to the Owner the morning after each collection.", files: ["src/lib/watch.ts", "src/lib/watchdigest.ts", "src/app/api/admin/watch/route.ts", "src/app/(hub)/watch/page.tsx"] }),

  // ── Self ────────────────────────────────────────────────────────
  N({ id: "self", parent: "atlas", label: "Self", kind: "group", detail: "How ATLAS changes herself, and the fence around that." }),
  N({ id: "self.repo", parent: "self", label: "GitHub repo", kind: "service", detail: "The source of truth for her own code. ATLAS reads and commits to it directly through her own bridge.", files: ["src/lib/github.ts", "src/app/api/admin/git/route.ts"], external: "https://github.com/your-github/atlas", live: "repo", cost: "free" }),
  N({ id: "self.vercel", parent: "self", label: "Vercel", kind: "service", detail: "Hosting and the deploy pipeline. Hobby plan - which is why there are exactly two scheduled jobs and a 60-second ceiling on any one request.", files: ["src/lib/vercel.ts", "src/app/api/admin/deploys/route.ts"], external: "https://vercel.com", live: "deploys", cost: "free (Hobby)" }),
  N({ id: "self.learn", parent: "self", label: "Evolution loop", kind: "lib", detail: "Three loops: learn the Owner continuously, propose her own edits onto a preview branch, track the frontier. The Owner ships or deletes.", files: ["src/lib/learning.ts", "src/app/api/learning/route.ts"] }),
  N({ id: "self.check", parent: "self", label: "Deep check", kind: "route", detail: "Fifteen gates over the whole project - static, behavioural, red team, soak - ending in a brief and a scorecard.", files: ["src/app/api/checkup/route.ts"] }),

  // ── Guards ──────────────────────────────────────────────────────
  N({ id: "guard", parent: "atlas", label: "Guards", kind: "group", detail: "What stops ATLAS, or anyone else, from doing the wrong thing." }),
  N({ id: "guard.session", parent: "guard", label: "Session gate", kind: "guard", detail: "One user, one passcode. Every path except login and the PWA assets needs the cookie; rotating the passcode signs out every device at once.", files: ["src/proxy.ts", "src/lib/auth.ts"] }),
  N({ id: "guard.headers", parent: "guard", label: "Security headers", kind: "guard", detail: "Frame denial, no MIME sniffing, same-origin referrers, and a permissions policy that grants the microphone and nothing else.", files: ["src/proxy.ts"] }),
  N({ id: "guard.bearer", parent: "guard", label: "Machine secrets", kind: "guard", detail: "Three server-to-server callers - the cron runner, the PC helper, the ElevenLabs bridge - each with its own bearer secret and none with the session cookie.", files: ["src/proxy.ts"] }),
  N({ id: "guard.ship", parent: "guard", label: "the Owner's ship gate", kind: "guard", detail: "Self-edit scope is unrestricted when the Owner asks, but nothing reaches production without their explicit go, and no secret is ever written into code or memory.", live: "shipGate" }),
];

/**
 * a.26 - the deep half of the map.
 *
 * the Owner asked for every detail that makes up ATLAS: the files behind each box,
 * what a token costs there, what the balance is with that platform, and the
 * settings it is actually built on. RAW above stays the shape and the
 * meaning; this is the depth, kept separate so the tree stays readable and
 * so a node can gain detail without its one-line definition growing to a
 * paragraph. They are merged into NODES below - there is still only one
 * exported list.
 *
 * Same rule as the rest of the map: if it leaves the codebase, take it out
 * of here too.
 */
const EXTRA: Record<string, Partial<MapNode>> = {
  atlas: {
    facts: [
      "Single user - there is no account system, only the Owner and a passcode",
      "Next.js App Router on Node, deployed on Vercel, database on Neon",
      "Every release bumps three constants together: package.json and both halves of src/lib/version.ts",
      "Ships only on the Owner explicit go - nothing self-deploys",
    ],
    files: ["package.json", "next.config.ts", "vercel.json", "src/app/layout.tsx", "src/lib/version.ts"],
    routes: ["/api/status", "/api/system", "/api/overview"],
  },

  ui: {
    facts: [
      "Tailwind v4, no component library - src/components/ui.tsx is the whole kit",
      "Dark only. There is no light theme and no toggle",
      "Every page is a client component that fetches its own data; there is no shared store",
    ],
  },
  "ui.shell": {
    facts: [
      "Owns the nav, the global voice orb and the page-context feed into a live call",
      "The orb is mounted here so it survives navigation between pages",
    ],
    files: ["src/components/shell.tsx", "src/components/voice.tsx"],
  },
  "ui.kit": {
    facts: [
      "Card, Row, Pill, Button, Field and the icon set - about 20 primitives",
      "globals.css holds the colour variables; nothing else defines a colour",
    ],
  },
  "ui.chat": {
    facts: [
      "The default screen. Streams from /api/chat token by token",
      "Temporary chats are not written to the messages table at all",
      "Dictation here goes through Whisper, not through either voice engine",
    ],
    routes: ["/api/chat", "/api/conversations", "/api/transcribe"],
  },
  "ui.today": { routes: ["/api/overview", "/api/events", "/api/inbox"], facts: ["The morning read: calendar, inbox triage and what memory thinks matters today"] },
  "ui.cal": { routes: ["/api/events", "/api/calendar/sources", "/api/events/import"], facts: ["Read and write, across every connected Google account", "Sources can be included or excluded per calendar", "Polls every 60s - Google push webhooks are on the parked list"] },
  "ui.proj": { routes: ["/api/projects", "/api/projects/entries"], facts: ["Projects are the long-lived containers memory hangs off"] },
  "ui.msg": { routes: ["/api/inbox", "/api/outbox", "/api/channels"], facts: ["Nothing leaves this screen without passing the outbox gate"] },
  "ui.mem": { routes: ["/api/memories", "/api/reflect"], facts: ["Shows what she has learned and lets the Owner delete any of it", "Duplicate clusters are visible here and in Settings, Knowledge"] },
  "ui.learn": { routes: ["/api/learning", "/api/prompts"], facts: ["Where her own prompts can be read and edited", "Prompt id 4 is the memory-extraction prompt - the one over-saving is traced to"] },
  "ui.auto": { routes: ["/api/pulse", "/api/push"], facts: ["Scheduled prompts and the pulse job", "Vercel Hobby runs cron at most once a day, which is what limits this screen"] },
  "ui.set": {
    facts: [
      "Seven rooms: Overview, Voice, Brains, Money, Knowledge, Security, Device",
      "Each tab fetches only its own data, so opening Settings does not ping every provider",
      "The Voice lab writes model, format, stability, similarity, speed, expressive, eagerness, fillers and her opening line straight to the agent with no deploy",
    ],
    routes: ["/api/settings", "/api/agents/setup", "/api/voicelog", "/api/checkup"],
  },
  "ui.sys": {
    facts: [
      "Hand-authored tree in src/lib/systemmap.ts, laid out in pure SVG - no graph library, deterministic layout",
      "Dashed lines are the relationships that break the tree",
      "Drag converts screen pixels to SVG units at grab time, with a 1.35 gain on top",
    ],
    routes: ["/api/system", "/api/checkup", "/api/admin/git"],
  },
  "ui.pwa": {
    facts: [
      "Installable on iPhone; the Siri shortcut opens straight into voice mode",
      "The service worker is deliberately thin - it does not cache API responses",
      "Push enrollment on the iPhone is still outstanding",
    ],
    files: ["public/sw.js", "public/manifest.webmanifest", "src/app/layout.tsx"],
  },
  brain: {
    facts: [
      "Eleven seats behind one interface - ten vendors plus the stub - built from the roster in src/lib/seats.ts; adding a brain is one entry there",
      "Claude is the primary; the other nine exist for the council and for graceful degradation",
      "Model ids come from env first, code default second, so a model can move without a deploy",
    ],
    routes: ["/api/chat", "/api/council", "/api/agents/llm"],
  },
  "brain.claude": {
    files: ["src/lib/providers.ts", "src/lib/atlas.ts", "src/lib/tools.ts"],
    env: ["ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "ANTHROPIC_FAST_MODEL"],
    priceKey: "anthropic",
    balance: "bal.anthropic",
    facts: [
      "claude-opus-5 - the whole persona, every tool call and every voice turn on the ElevenLabs track",
      "a.85: claude-sonnet-5 is the fast tier (ANTHROPIC_FAST_MODEL) - memory extraction, consolidation, rolling transcript summaries and the check brief; nothing the Owner reads or hears",
      "Streams token by token into chat; the voice bridge waits for the whole reply",
      "This is the seat in the critical path of every ElevenLabs turn, and the 5.4s that the spoken filler is covering for",
    ],
  },
  "brain.openai": {
    files: ["src/lib/providers.ts"],
    env: ["OPENAI_API_KEY", "OPENAI_MODEL"],
    priceKey: "openai",
    balance: "bal.openai",
    facts: [
      "Council seat, and the account behind the built-in voice, dictation and TTS",
      "This one key is a single point of failure for three separate capabilities",
      "a.114: gpt-5.6-terra by default - gpt-5.2 was still billed but no longer listed as a current model",
    ],
  },
  "brain.xai": { files: ["src/lib/providers.ts"], env: ["XAI_API_KEY", "XAI_MODEL"], priceKey: "xai", balance: "bal.xai", facts: ["Council seat only", "Consistently the slowest seat - 9.3s on the last live ping", "a.114: moved from grok-4, which xAI no longer serves, to grok-4.6"] },
  "brain.gemini": { files: ["src/lib/providers.ts"], env: ["GEMINI_API_KEY", "GEMINI_MODEL"], priceKey: "gemini", balance: "bal.gemini", facts: ["Council seat only; an AI Studio key starts on a free tier", "Fastest seat at 0.6s - and currently returning EMPTY CONTENT to a one-word ping while reporting success. Open bug.", "gemini-flash-latest is an alias: the model can change under ATLAS without a deploy"] },
  "brain.deepseek": { files: ["src/lib/providers.ts"], env: ["DEEPSEEK_API_KEY", "DEEPSEEK_MODEL"], priceKey: "deepseek", balance: "bal.deepseek", facts: ["Council seat only", "Cheapest seat by an order of magnitude; peak hours cost double"] },
  "brain.mistral": { files: ["src/lib/providers.ts"], env: ["MISTRAL_API_KEY", "MISTRAL_MODEL"], priceKey: "mistral", balance: "bal.mistral", facts: ["Council seat only", "Second fastest at 0.4s"] },
  "brain.groq": { files: ["src/lib/providers.ts", "src/lib/seats.ts"], env: ["GROQ_API_KEY", "GROQ_MODEL"], priceKey: "groq", balance: "bal.groq", facts: ["Council seat only (a.114)", "Meta's open Llama - a second open-weights lineage on the table", "Free plan with per-minute and per-day limits"] },
  "brain.cerebras": { files: ["src/lib/providers.ts", "src/lib/seats.ts"], env: ["CEREBRAS_API_KEY", "CEREBRAS_MODEL"], priceKey: "cerebras", balance: "bal.cerebras", facts: ["Council seat only (a.114)", "Alibaba's open Qwen", "Free trial tier with rate limits"] },
  "brain.openrouter": { files: ["src/lib/providers.ts", "src/lib/seats.ts"], env: ["OPENROUTER_API_KEY", "OPENROUTER_MODEL"], priceKey: "openrouter", balance: "bal.openrouter", facts: ["Council seat only (a.114)", "One key reaches hundreds of models; OPENROUTER_MODEL decides which one this seat is", "Defaults to a free model, so it costs nothing until told otherwise"] },
  "brain.perplexity": { files: ["src/lib/providers.ts", "src/lib/seats.ts"], env: ["PERPLEXITY_API_KEY", "PERPLEXITY_MODEL"], priceKey: "perplexity", balance: "bal.perplexity", facts: ["Council seat only (a.114)", "The only seat that searches the live web before it answers - the council's fact-checker", "Billed per token plus a per-request fee; about a cent a council call"] },
  "brain.stub": { files: ["src/lib/providers.ts"], priceKey: "stub", facts: ["Canned replies, always available", "Exists so a missing key degrades to something polite instead of a stack trace"] },
  "brain.council": {
    facts: [
      "Puts one question to every seated brain - up to nine - and synthesises the answers; COUNCIL_SEATS narrows the table",
      "Up to nine live calls a round - the most expensive single action in the app",
      "Sessions and turns are kept, so a past council can be re-read",
    ],
    routes: ["/api/council"],
  },
  "brain.tools": {
    facts: [
      "One registry, reached identically by chat, by the ElevenLabs bridge and by the built-in engine",
      "Calendar read and write, mail read, memory, projects, the PC helper and the outbox",
      "Anything that leaves the building goes through the outbox gate first - the registry cannot send",
    ],
    routes: ["/api/agents/llm", "/api/chat"],
  },

  voice: {
    facts: [
      "Two complete engines, chosen per device and swappable mid-call",
      "Realism Spec gates: barge-in stops same-tick, TTFA p50 under 1000ms, 80% of replies at 10 words or fewer, zero unprompted speech",
      "Which engine is live is a localStorage decision, so it can differ between their PC and their phone",
    ],
    files: ["src/components/voice.tsx", "src/lib/agents.ts", "src/lib/realtime.ts"],
  },
  "voice.el": {
    env: ["ELEVENLABS_API_KEY", "ELEVENLABS_AGENT_ID", "AGENT_BRIDGE_SECRET"],
    balance: "bal.elevenlabs",
    routes: ["/api/agents/token", "/api/agents/setup", "/api/agents/llm"],
    pricing: [
      "Creator plan, $22 a month",
      // a.41: the allowance is not a constant. It is the plan's monthly grant
      // PLUS whatever pay-as-you-go credit sits on the account, and it moved
      // by the top-up amount the night Auto Top Up went on. The live figure
      // and the top-up posture are read from the ElevenLabs API in
      // /api/system and shown as bal.elevenlabs. Do not restate them here.
      "Credit allowance and top-up posture are read live - see bal.elevenlabs",
      "About 440-670 credits a minute, measured from her own call records",
      // a.33 corrected this from $0.08 to $0.18 in pricing.ts and the fix never
      // reached this file, so the system map quoted the Owner the wrong price for six
      // releases. Re-confirmed $0.18 on the plan-comparison table 2026-08-19.
      "$0.18 a minute over the allowance, when top-up is on",
      "Silence longer than 10 seconds bills at 5%",
    ],
    facts: [
      "The default engine. Her actual designed voice lives here - that is the whole reason for the monthly floor",
      "Every turn goes through Claude, so the brain sits in the critical path",
      "Calls are capped at 900 seconds",
      "A partial PATCH to the agent resets whatever it omits to current defaults - always send whole subtrees",
    ],
  },
  "voice.el.voice": {
    files: ["src/app/api/agents/setup/route.ts"],
    facts: [
      "eleven_v3_conversational with expressive mode on",
      "Output pcm_24000, which must stay equal to EL_OUT_RATE in src/lib/agents.ts or she plays back slow and low",
      "Phoneme tags follow the model - v3 steers with audio tags instead",
      "Stability, similarity, speed and the opening line are all editable in Settings, Voice, without a deploy",
    ],
  },
  "voice.el.asr": {
    files: ["src/app/api/agents/setup/route.ts", "src/lib/agents.ts"],
    facts: [
      "scribe_realtime, stated explicitly so a partial patch cannot drift it again",
      "Uplink pcm_16000 on purpose - Scribe is trained there and a wider uplink buys only cellular data",
      "16 boosted keywords, chosen to be load-bearing in the Owner life and rare in general English",
      "The microphone downsampler is two cascaded Butterworth biquads at 7 kHz. Before a.23 it was a 3-sample box average, which folded everything above 8 kHz back into their voice and turned calendar into toilet",
    ],
  },
  "voice.el.bridge": {
    env: ["AGENT_BRIDGE_SECRET"],
    routes: ["/api/agents/llm", "/api/agents/llm/chat/completions"],
    facts: [
      "An OpenAI-shaped endpoint that ElevenLabs calls and Claude answers",
      "This is how her persona, memory and tools stay canonical no matter which engine is speaking",
      "Bearer-authenticated with its own secret - it is the one route that must be reachable without the Owner session",
      "A voice-specific faster model behind this endpoint is the obvious lever on latency and has not been tried",
    ],
  },
  "voice.rt": {
    env: ["OPENAI_API_KEY", "REALTIME_MODEL"],
    routes: ["/api/realtime/token"],
    pricing: [
      "gpt-realtime-2.1: $32 per 1M audio input tokens, $64 per 1M audio output",
      "Text is a rounding error next to the audio",
      "gpt-realtime-2.1-mini is roughly a third the cost and is a one-env-var change",
      "No monthly floor - it costs nothing when unused",
    ],
    facts: [
      "The fallback, and the faster of the two at about 0.8s",
      "Answers from its own head unless it decides it needs the Owner world - 0 brain calls across 5 logged turns is why its measured numbers are flattered",
      "Accent is prompt-limited and sits at the 2.1 ceiling",
    ],
  },
  "voice.pipe": {
    routes: ["/api/transcribe", "/api/tts"],
    pricing: ["Whisper $0.006 a minute", "tts-1 $15 per 1M characters"],
    facts: ["The pre-realtime path: record, transcribe, think, speak", "Still what powers dictation in chat", "Retired as a voice mode, kept as a component"],
  },
  "voice.metrics": {
    files: ["src/app/api/voicelog/route.ts", "src/db/schema.ts"],
    routes: ["/api/voicelog"],
    facts: [
      "voice_events and voice_sessions in Postgres - durable since a.22",
      "It used to be an in-memory ring buffer per serverless instance, which forgot and lied by omission",
      "Every row before 2026-08-18 measured a broken audio chain: the bake-off baseline is void",
      "a.30: the same route carries op:turn, which files spoken turns into conversations - batched about every 5s and flushed with sendBeacon on pagehide",
    ],
  },
  mem: {
    facts: [
      "Extract, consolidate, retrieve - three separate jobs with three separate prompts",
      "Retrieval is embedding-based with a keyword fallback",
      "Over-saving is the known weakness. a.31 found why it never healed: consolidation sent all 900+ memories in one prompt against an 8192-token output budget, came back truncated, and returned skipped - daily, for weeks, while the count grew",
      "The duplicate-cluster metric used to read exactly 15 because the query was LIMIT 15 and the gate reported the list length. It counts to 60 now",
      "The largest clusters were facts about ATLAS herself - her source code, her homepage heading, her own scheduled prompt. Both extraction prompts now ban that category outright",
    ],
    routes: ["/api/memories", "/api/reflect", "/api/prompts"],
  },
  "mem.db": {
    files: ["src/db/index.ts", "src/db/schema.ts", "drizzle.config.ts"],
    env: ["DATABASE_URL"],
    balance: "bal.neon",
    pricing: ["Free plan, $0", "0.5 GB storage, 100 compute-hours a month, 5 GB egress", "Over the limit suspends compute rather than billing"],
    facts: [
      "Neon serverless Postgres, driven by Drizzle. 18 tables, 5 migrations",
      "Scale-to-zero after 5 minutes idle is mandatory on the free plan - the first query after a quiet spell pays the wake-up",
      "pgvector holds the memory embeddings",
    ],
  },
  "mem.memories": { files: ["src/lib/memory.ts", "src/db/schema.ts"], facts: ["One row per learned fact, with a source and an embedding", "Her oldest memory is dated 2026-08-15 - she is days old, so every memory being new is correct, not a bug"] },
  "mem.conv": { files: ["src/app/api/conversations/route.ts", "src/db/schema.ts", "src/app/api/voicelog/route.ts", "src/lib/realtime.ts", "src/lib/agents.ts"], routes: ["/api/conversations", "/api/voicelog"], facts: ["Conversations and their messages", "Temporary chats are never written here", "a.30: voice calls land here too - kind is text or voice, engine is el or rt, external_id points at the ElevenLabs record of the call (which keeps the audio and the per-turn timings)", "voice_conversations maps a client-side voice session to its row, so a mid-call failover and a cold resume both stay one conversation", "30 historic ElevenLabs calls were imported on 2026-08-18; rt calls before a.30 are unrecoverable, no server-side transcript exists"] },
  "mem.events": { files: ["src/lib/calendar-sync.ts", "src/db/schema.ts"], facts: ["A local mirror of Google Calendar so Today can render without a round trip", "Refreshed by a 60-second poll"] },
  "mem.proj": { files: ["src/app/api/projects/route.ts", "src/db/schema.ts"], facts: ["Projects and their entries - the containers memory hangs off"] },
  "mem.pref": { files: ["src/db/ingest-questionnaire.ts", "src/db/schema.ts"], facts: ["How the Owner wants to be spoken to and worked with", "Seeded from QUESTIONNAIRE.md, added to as she learns"] },
  "mem.voice": { files: ["src/db/schema.ts", "src/app/api/voicelog/route.ts"], facts: ["One row per call: engine, turns, TTFA percentiles, brevity, brain calls", "This is the table the engine decision will be made from"] },
  "mem.retr": {
    facts: [
      "Embeddings first, keyword search as the fallback so a cold embedding service cannot blind her",
      "Retrieval runs before every brain call, including voice turns",
    ],
    env: ["OPENAI_API_KEY"],
  },
  "mem.reflect": { facts: ["The nightly pass: consolidate, dedupe, decide what mattered", "Prompt id 4 is the extraction prompt and is where the duplicate problem has to be fixed - the data is a symptom"], routes: ["/api/reflect"] },

  hands: { facts: ["Everything that reaches out of the browser", "Anything that leaves the building passes the outbox gate first"] },
  "hands.gcal": {
    env: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    balance: "bal.google",
    routes: ["/api/events", "/api/calendar/sources", "/api/google/auth", "/api/google/callback"],
    pricing: ["Free - quota, not money", "1,000,000 queries a day"],
    facts: ["Two Google accounts connected", "Read and write, with per-calendar include and exclude", "Polls every 60 seconds; push webhooks are parked"],
  },
  "hands.gmail": {
    env: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    balance: "bal.google",
    routes: ["/api/inbox"],
    facts: ["Read and triage only", "Archive, mark-read and reply-draft need gmail.modify re-consent and are parked", "Drafting a reply is allowed; sending it is not, without the gate"],
  },
  "hands.outbox": {
    files: ["src/app/api/outbox/route.ts", "src/app/api/outbox/[id]/route.ts", "src/lib/messaging.ts"],
    routes: ["/api/outbox"],
    facts: ["Nothing addressed to another human leaves without the Owner approving it", "Applies identically to chat, to voice and to scheduled jobs", "This is a hard gate, not a preference"],
  },
  "hands.pc": {
    env: ["HELPER_SECRET"],
    routes: ["/api/helper"],
    pricing: ["Free - it is a daemon on their own machine"],
    facts: [
      "Server side is live, enforced, smoke-tested 8 of 8, secret rotated",
      "The daemon has never actually run - one command in ~/Downloads is all that is left",
      "Files, status, browser tabs and writing to the Desktop, all audit-logged",
      "Largest single capability unlock left in v0.9",
    ],
  },
  "hands.push": { env: ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"], routes: ["/api/push"], pricing: ["Free - Web Push"], facts: ["Keys are present and the server side works", "The iPhone has still not been enrolled - carried over five sessions running"] },
  "hands.pulse": { env: ["CRON_SECRET"], routes: ["/api/pulse"], facts: ["The scheduled heartbeat: sync calendars, run due prompts, reflect", "Vercel Hobby runs cron at most once a day, which is the real ceiling on this", "a.95: runs the Watch collector when its last pass is older than a week"] },
  "hands.watch": { routes: ["/api/admin/watch"], facts: ["watch_sources / watch_items / watch_digests; feed, html-pattern and manual (logged-in) kinds", "One fast-tier call per weekly run for the why-it-is-notable lines; the digest's candidates get a vision read of their thumbnails first", "The council picks the digest's five and the DA attacks the pick list; delivery is an HTML email to the Owner plus /watch", "Logged-in places (Instagram, LinkedIn, Mobbin) are listed but never fetched from the server"] },

  self: { facts: ["ATLAS reading, changing and watching her own code", "Scope is unrestricted when the Owner asks; the secrets refusal and their ship gate are absolute"] },
  "self.repo": {
    env: ["GITHUB_TOKEN", "GITHUB_REPO"],
    routes: ["/api/admin/git"],
    balance: "bal.github",
    pricing: ["Free", "5,000 REST calls an hour on a personal token"],
    facts: [
      "Read, commit, branch and merge her own source",
      "This is also the only channel a cloud Claude session has into the repo",
      "GITHUB_REPO was set in all three environments on 2026-08-18 (a.31) to the same value the code already fell back to, so nothing changed behaviour and nothing depends on the default any more",
      "Token atlas-self-edit expires 13 Nov 2026",
    ],
  },
  "self.vercel": {
    env: ["VERCEL_TOKEN"],
    routes: ["/api/admin/deploys"],
    balance: "bal.vercel",
    pricing: ["Hobby, $0", "Cron at most once a day", "Functions may run 300s with Fluid compute, 60s on older projects", "100 GB of transfer a month"],
    facts: [
      "Auto-deploys every push to main; branches get previews, which is the type and lint check",
      "Vercel can silently skip a merge commit whose tree it already built on the branch - always confirm /api/status moved",
      "Token atlas-deploy-3 expires around 14 Nov 2026, the same week as the GitHub one",
    ],
  },
  "self.learn": { routes: ["/api/learning"], facts: ["Watches the Owner, proposes her own edits onto a preview branch, and they ship them", "One proposal in about 36 hours - under-proposing, and the same prompt-tuning job as the memory over-saving"] },
  "self.check": {
    routes: ["/api/checkup"],
    facts: [
      "Fifteen gates over the whole project, ending in a written brief and a scorecard",
      "Step-shaped because it is driven from the browser one gate at a time - which also means the Owner watches it happen",
      "Repair what is safe only ever re-derives configuration. Never code, never data",
      "Last run against production: 14 pass, 1 warn, 0 fail",
    ],
  },

  guard: { facts: ["Four layers, none of them optional"] },
  "guard.session": { env: ["ATLAS_PASSCODE"], routes: ["/api/login", "/api/logout"], facts: ["One passcode, one signed cookie, no account system", "Nine sensitive routes refused an unauthenticated caller on the last check, and a forged cookie got a 401"] },
  "guard.headers": { facts: ["CSP, HSTS, frame-ancestors and referrer policy on every response", "Set in the proxy so no route can forget them"] },
  "guard.bearer": { env: ["AGENT_BRIDGE_SECRET", "CRON_SECRET", "HELPER_SECRET"], facts: ["Three machine callers that must work without the Owner session: the ElevenLabs bridge, the cron job and the PC helper", "Each has its own secret - one leak does not open the other two"] },
  "guard.ship": { facts: ["ATLAS may write code and open a branch. She may not deploy it", "Merging to main is the Owner alone, every time", "This is the gate that makes unrestricted self-edit safe to have"] },
};

/** The tree and its depth, merged. One list, as far as the page is concerned. */
export const NODES: MapNode[] = RAW.map((n) => ({ ...n, ...(EXTRA[n.id] ?? {}) }));


export const LINKS: MapLink[] = [
  { from: "voice.el.bridge", to: "brain.claude", label: "every turn" },
  { from: "voice.rt", to: "brain.claude", label: "when she needs their world" },
  { from: "voice.pipe", to: "brain.openai", label: "Whisper + TTS" },
  { from: "brain.tools", to: "hands.gcal", label: "" },
  { from: "brain.tools", to: "hands.gmail", label: "" },
  { from: "brain.tools", to: "hands.pc", label: "" },
  { from: "brain.tools", to: "mem.retr", label: "" },
  { from: "mem.reflect", to: "brain.claude", label: "nightly" },
  { from: "self.check", to: "brain.claude", label: "writes the report" },
  { from: "self.learn", to: "self.repo", label: "preview branch" },
  { from: "hands.outbox", to: "guard.ship", label: "" },
  { from: "voice.el", to: "voice.rt", label: "fails over to" },
];

/** Environment variables ATLAS depends on. Names only - never values. */
export const ENV_KEYS: { key: string; what: string; critical: boolean }[] = [
  { key: "DATABASE_URL", what: "Neon Postgres connection", critical: true },
  { key: "ATLAS_PASSCODE", what: "the single-user passcode", critical: true },
  { key: "ANTHROPIC_API_KEY", what: "Claude, the primary brain", critical: true },
  { key: "OPENAI_API_KEY", what: "realtime voice, dictation, TTS, council seat", critical: true },
  { key: "XAI_API_KEY", what: "Grok council seat", critical: false },
  { key: "GEMINI_API_KEY", what: "Gemini council seat", critical: false },
  { key: "DEEPSEEK_API_KEY", what: "DeepSeek council seat", critical: false },
  { key: "MISTRAL_API_KEY", what: "Mistral council seat", critical: false },
  { key: "ELEVENLABS_API_KEY", what: "her voice", critical: false },
  { key: "ELEVENLABS_AGENT_ID", what: "which agent is hers", critical: false },
  { key: "AGENT_BRIDGE_SECRET", what: "ElevenLabs to Claude bridge auth", critical: false },
  { key: "GOOGLE_CLIENT_ID", what: "calendar and mail OAuth", critical: false },
  { key: "GOOGLE_CLIENT_SECRET", what: "calendar and mail OAuth", critical: false },
  { key: "GITHUB_TOKEN", what: "self-edit: reading and committing her own code", critical: false },
  { key: "GITHUB_REPO", what: "which repository is hers", critical: false },
  { key: "VERCEL_TOKEN", what: "deploy observatory", critical: false },
  { key: "CRON_SECRET", what: "scheduled job auth", critical: false },
  { key: "HELPER_SECRET", what: "PC helper auth", critical: false },
  { key: "VAPID_PUBLIC_KEY", what: "web push", critical: false },
  { key: "VAPID_PRIVATE_KEY", what: "web push", critical: false },
];
