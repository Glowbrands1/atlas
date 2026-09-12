/**
 * a.57 - every environment variable ATLAS reads, declared in one place, and
 * checked before a build is allowed to finish. Item E2.
 *
 * The case for it, found while writing it rather than assumed:
 *
 *   auth.ts line 51:  const pass = process.env.ATLAS_PASSCODE ?? "atlas";
 *   auth.ts line 42:  ATLAS_SESSION_SECRET ?? ATLAS_PASSCODE ?? "atlas"
 *
 * If ATLAS_PASSCODE is ever absent from Vercel - a typo when renaming it, a
 * variable scoped to Production but not Preview, a project restored from a
 * backup - the site does not break. It comes up with the passcode "atlas" and
 * signs its session cookies with the key "atlas", and everything looks green.
 * That is the whole shape of the problem: a missing variable that produces a
 * WORKING site rather than a broken one is invisible until someone else
 * finds it.
 *
 * So the check runs at build time, from next.config.ts, where the only thing
 * it can break is a deploy that has not happened yet. It is deliberately NOT
 * at request time: isValidSession fails closed and recoverably for exactly
 * this reason (a throw in the edge gate is a 500 on every route), and an env
 * check that throws on a cold start would be the same outage with a
 * different name.
 *
 * Three levels:
 *   required - absent means a broken or, worse, a silently WRONG site. Fails
 *              the build.
 *   expected - a whole feature is off without it. Named loudly, does not
 *              fail the build, because ATLAS is meant to run with the voice or
 *              the PC helper or Google switched off.
 *   optional - a knob with a code default. Never fails anything; the report
 *              lists which defaults are actually in force, which is the
 *              question E2 was written to answer about OPENAI_MODEL.
 *
 * No imports, so the tests need no environment of their own and next.config
 * can load it before anything else exists.
 */

export type EnvLevel = "required" | "expected" | "optional";

export interface EnvSpec {
  name: string;
  level: EnvLevel;
  /** What is lost when it is missing. Read out loud in the build log. */
  why: string;
  /** The value the code falls back to, when there is one. */
  fallback?: string;
}

export const ENV_SPEC: readonly EnvSpec[] = [
  // --- required ---
  {
    name: "DATABASE_URL",
    level: "required",
    why: "every memory, conversation, project and calendar row",
    fallback: "postgres://atlas:atlas_dev@localhost:5432/atlas",
  },
  {
    name: "ATLAS_PASSCODE",
    level: "required",
    why: "the passcode to the site AND, via ATLAS_SESSION_SECRET, the key session cookies are signed with - it falls back to the literal string atlas, which is a working site with no lock on it",
    fallback: "atlas",
  },
  {
    name: "ANTHROPIC_API_KEY",
    level: "required",
    why: "the only provider that implements chatWithTools; without it every turn is a failover turn with no hands",
  },

  // --- expected: a feature goes dark, the site does not ---
  { name: "ATLAS_SESSION_SECRET", level: "expected", why: "signs session cookies independently of the passcode, so rotating one does not force the other" },
  { name: "OPENAI_API_KEY", level: "expected", why: "realtime voice, TTS and transcription" },
  { name: "ELEVENLABS_API_KEY", level: "expected", why: "the ElevenLabs voice track" },
  { name: "ELEVENLABS_AGENT_ID", level: "expected", why: "which ElevenLabs agent the voice track connects to" },
  { name: "GITHUB_TOKEN", level: "expected", why: "reading and committing ATLAS's own source" },
  { name: "GITHUB_REPO", level: "expected", why: "which repository the self-edit tools point at" },
  { name: "VERCEL_TOKEN", level: "expected", why: "preview and production deploys, and the deploy log reader" },
  { name: "VERCEL_PROJECT_ID", level: "expected", why: "which Vercel project the deploy tools act on" },
  { name: "HELPER_SECRET", level: "expected", why: "authenticates the PC helper; without it the PC tools cannot be reached" },
  { name: "AGENT_BRIDGE_SECRET", level: "expected", why: "authenticates the voice bridge" },
  { name: "CRON_SECRET", level: "expected", why: "authenticates the daily pulse" },
  { name: "HOLDINGS_INGEST_SECRET", level: "optional", why: "authenticates the daily brokerage-holdings importer; without it the Finances investing view stops refreshing (s11)" },
  { name: "ATLAS_AUTOMATION_SECRET", level: "optional", why: "lets a script prove it is a script, so an automated sign-in is logged but does not alert the Owner as a new person (a.117)", fallback: "CRON_SECRET" },
  { name: "GOOGLE_CLIENT_ID", level: "expected", why: "Gmail and Calendar" },
  { name: "GOOGLE_CLIENT_SECRET", level: "expected", why: "Gmail and Calendar" },
  { name: "GOOGLE_REDIRECT_BASE", level: "expected", why: "where Google sends the OAuth callback" },
  { name: "GMAIL_PERSONAL_USER", level: "expected", why: "the personal account outgoing mail is sent from", fallback: "the personal address in lib/accounts.ts" },
  { name: "GMAIL_PERSONAL_PASS", level: "expected", why: "sending mail from the personal account" },
  { name: "GMAIL_WORK_USER", level: "expected", why: "the work account outgoing mail is sent from", fallback: "the work address in lib/accounts.ts" },
  { name: "GMAIL_WORK_PASS", level: "expected", why: "sending mail from the work account" },
  { name: "VAPID_PUBLIC_KEY", level: "expected", why: "push notifications to the iPhone" },
  { name: "VAPID_PRIVATE_KEY", level: "expected", why: "push notifications to the iPhone" },
  { name: "VAPID_SUBJECT", level: "expected", why: "the contact address push services require" },
  { name: "GEMINI_API_KEY", level: "expected", why: "the Gemini council seat and voice transcription" },

  // --- optional: council seats that are simply off when unset ---
  { name: "XAI_API_KEY", level: "optional", why: "the xAI council seat" },
  { name: "DEEPSEEK_API_KEY", level: "optional", why: "the DeepSeek council seat" },
  { name: "MISTRAL_API_KEY", level: "optional", why: "the Mistral council seat" },
  // a.114 - four more seats. Groq, Cerebras and OpenRouter have free tiers;
  // Perplexity is the one seat that searches the live web before it answers.
  { name: "GROQ_API_KEY", level: "optional", why: "the Groq council seat (Llama, free tier)" },
  { name: "CEREBRAS_API_KEY", level: "optional", why: "the Cerebras council seat (Qwen, free tier)" },
  { name: "OPENROUTER_API_KEY", level: "optional", why: "the OpenRouter council seat (one key, any model; free model by default)" },
  { name: "PERPLEXITY_API_KEY", level: "optional", why: "the Perplexity council seat - the only one that searches the web" },
  { name: "COUNCIL_SEATS", level: "optional", why: "which brains sit on the council, as comma-separated provider ids (e.g. gemini,groq,perplexity)", fallback: "every brain with a key" },
  { name: "VERCEL_TEAM_ID", level: "optional", why: "only needed when the project sits under a team" },
  { name: "OWNER_SMS_GATEWAY", level: "expected", why: "the carrier gateway texts are sent through; the code default is a PLACEHOLDER number, so texts silently go nowhere real until this is set", fallback: "5555550100@carrier-gateway.example (not a real number)" },

  // --- optional: knobs with code defaults ---
  { name: "ANTHROPIC_MODEL", level: "optional", why: "which Claude answers", fallback: "claude-opus-5" },
  { name: "ANTHROPIC_FAST_MODEL", level: "optional", why: "the fast tier: memory extraction, consolidation, transcript summaries, the check brief", fallback: "claude-sonnet-5" },
  { name: "OPENAI_MODEL", level: "optional", why: "the OpenAI council seat's model", fallback: "gpt-5.6-terra" },
  { name: "OPENAI_BASE_URL", level: "optional", why: "OpenAI endpoint override", fallback: "https://api.openai.com/v1" },
  { name: "XAI_MODEL", level: "optional", why: "the xAI seat's model", fallback: "grok-4.6" },
  { name: "XAI_BASE_URL", level: "optional", why: "xAI endpoint override", fallback: "https://api.x.ai/v1" },
  { name: "DEEPSEEK_MODEL", level: "optional", why: "the DeepSeek seat's model", fallback: "deepseek-chat" },
  { name: "DEEPSEEK_BASE_URL", level: "optional", why: "DeepSeek endpoint override", fallback: "https://api.deepseek.com/v1" },
  { name: "MISTRAL_MODEL", level: "optional", why: "the Mistral seat's model", fallback: "mistral-large-latest" },
  { name: "GROQ_MODEL", level: "optional", why: "the Groq seat's model", fallback: "llama-3.3-70b-versatile" },
  { name: "CEREBRAS_MODEL", level: "optional", why: "the Cerebras seat's model", fallback: "qwen-3.8-27b" },
  { name: "OPENROUTER_MODEL", level: "optional", why: "the OpenRouter seat's model - any id on openrouter.ai/models", fallback: "nvidia/nemotron-3.5-lightning:free" },
  { name: "PERPLEXITY_MODEL", level: "optional", why: "the Perplexity seat's model", fallback: "sonar" },
  { name: "MISTRAL_BASE_URL", level: "optional", why: "Mistral endpoint override", fallback: "https://api.mistral.ai/v1" },
  { name: "GEMINI_MODEL", level: "optional", why: "the Gemini seat's model", fallback: "gemini-flash-latest" },
  { name: "GEMINI_TRANSCRIBE_MODEL", level: "optional", why: "the model used to transcribe audio" },
  { name: "EMBEDDING_MODEL", level: "optional", why: "the embedding model behind memory retrieval" },
  { name: "REALTIME_MODEL", level: "optional", why: "the OpenAI realtime voice model", fallback: "gpt-realtime-2.1" },
  { name: "REALTIME_EFFORT", level: "optional", why: "realtime reasoning effort", fallback: "minimal" },
  { name: "REALTIME_EAGERNESS", level: "optional", why: "how readily realtime voice interrupts", fallback: "high" },
  { name: "REALTIME_VAD", level: "optional", why: "voice activity detection mode", fallback: "semantic_vad" },
  { name: "REALTIME_SILENCE_MS", level: "optional", why: "how long a pause runs before realtime answers" },
  { name: "REALTIME_SPEED", level: "optional", why: "realtime speaking rate" },
  { name: "REALTIME_VOICE", level: "optional", why: "which realtime voice" },
  { name: "REALTIME_INSTRUCTIONS", level: "optional", why: "extra realtime system instructions" },
  { name: "RT_TRANSCRIBE_MODEL", level: "optional", why: "realtime transcription model" },
  { name: "STT_MODEL", level: "optional", why: "speech-to-text model" },
  { name: "TTS_MODEL", level: "optional", why: "text-to-speech model" },
  { name: "TTS_VOICE", level: "optional", why: "text-to-speech voice" },
  { name: "TTS_SPEED", level: "optional", why: "text-to-speech rate" },
  { name: "TTS_INSTRUCTIONS", level: "optional", why: "extra text-to-speech instructions" },
  { name: "NEXT_PUBLIC_VOICE_ENGINE", level: "optional", why: "which voice engine the browser starts with" },
  { name: "CHECKUP_PROVIDER_MS", level: "optional", why: "how long one brain gets to answer the checkup liveness ping", fallback: "20000" },
  { name: "COUNCIL_ROUNDS", level: "optional", why: "how many discussion rounds a council session runs" },
  { name: "COUNCIL_DA", level: "optional", why: "the Devil's Advocate phase; set to 0 to roll it back with no deploy" },
  { name: "COUNCIL_DA_MS", level: "optional", why: "budget for the whole DA phase" },
  { name: "COUNCIL_DA_CALL_MS", level: "optional", why: "budget for one DA call" },
  { name: "COUNCIL_DA_REBUTTAL_MS", level: "optional", why: "budget for a DA rebuttal" },
  { name: "ATLAS_LEGACY_SESSION", level: "optional", why: "accepts the pre-a.52 cookie; set to off once the Owner has signed in again", fallback: "on" },
  { name: "CSP_ENFORCE", level: "optional", why: "sends the Content-Security-Policy as an ENFORCED header instead of report-only; flip to 'on' once a real voice call has left the CSP report sink quiet (s06)", fallback: "off (report-only, browser blocks nothing)" },
  { name: "SELF_EDIT_ENABLED", level: "optional", why: "commit, merge and delete through /api/admin/git; defaults OPEN", fallback: "true" },
  { name: "ATLAS_AUTOPILOT", level: "optional", why: "lets the AUTOMATIONS take actions on their own — calendar writes, PC commands, code edits, auto-applying project-marker fixes. OFF by default: automations propose and notify, the Owner approves. Set to 'on' only to let them act unattended", fallback: "off (automations act only with the Owner's approval)" },
  { name: "NEXT_PUBLIC_OWNER_NAME", level: "optional", why: "the name the hub greets them by; NEXT_PUBLIC_ so it also reaches client components like the login screen", fallback: "Owner" },
  { name: "OWNER_NAME", level: "optional", why: "the name the hub greets them by; display only, never a secret", fallback: "Owner" },
  { name: "ATLAS_PROJECTS_DIR", level: "optional", why: "where the Owner's project folders live on their PC, relative to their home folder; read by ledger, projcheck, projrepair and the skill forge", fallback: "Documents/Claude Projects" },
  // NEXT_PUBLIC_, because the Integrations room that pre-fills the OAuth flow
  // is a client component. Display and routing only — never a credential.
  { name: "NEXT_PUBLIC_OWNER_PERSONAL_EMAIL", level: "optional", why: "the Owner's personal Google account; pre-fills the Connect flow and labels the account", fallback: "owner.personal@example.com" },
  { name: "NEXT_PUBLIC_OWNER_WORK_EMAIL", level: "optional", why: "the Owner's work Google account; the whole-address test that decides which connected account is the work one", fallback: "owner.work@example-company.com" },
];

export interface EnvReport {
  ok: boolean;
  missingRequired: EnvSpec[];
  missingExpected: EnvSpec[];
  onFallback: EnvSpec[];
  presentCount: number;
  declaredCount: number;
}

function isSet(v: string | undefined): boolean {
  return typeof v === "string" && v.trim() !== "";
}

export function inspectEnv(env: Record<string, string | undefined>): EnvReport {
  const missingRequired: EnvSpec[] = [];
  const missingExpected: EnvSpec[] = [];
  const onFallback: EnvSpec[] = [];
  let presentCount = 0;

  for (const spec of ENV_SPEC) {
    if (isSet(env[spec.name])) {
      presentCount++;
      continue;
    }
    if (spec.level === "required") missingRequired.push(spec);
    else if (spec.level === "expected") missingExpected.push(spec);
    if (spec.fallback !== undefined) onFallback.push(spec);
  }

  return {
    ok: missingRequired.length === 0,
    missingRequired,
    missingExpected,
    onFallback,
    presentCount,
    declaredCount: ENV_SPEC.length,
  };
}

const RULE = "────────────────────────────────────────────────────────";

/** A block meant to be read in a Vercel build log at 2am. */
export function formatEnvReport(report: EnvReport): string {
  const lines: string[] = [RULE, "ATLAS env check — " + report.presentCount + " of " + report.declaredCount + " declared variables set"];

  if (report.missingRequired.length) {
    lines.push("", "MISSING, AND THE BUILD STOPS HERE:");
    for (const s of report.missingRequired) {
      lines.push("  " + s.name + " — " + s.why);
      if (s.fallback !== undefined)
        lines.push("      without it the code silently uses: " + s.fallback);
    }
  }

  if (report.missingExpected.length) {
    lines.push("", "Not set — the build continues, these features do not:");
    for (const s of report.missingExpected) lines.push("  " + s.name + " — " + s.why);
  }

  if (report.onFallback.length) {
    lines.push("", "Running on a code default, not a value anyone chose:");
    for (const s of report.onFallback)
      lines.push("  " + s.name + " = " + String(s.fallback) + "  (" + s.why + ")");
  }

  if (report.ok && !report.missingExpected.length && !report.onFallback.length)
    lines.push("", "Everything declared is set explicitly.");

  lines.push(RULE);
  return lines.join("\n");
}

/**
 * Called from next.config.ts. Prints the report, then throws if anything
 * required is absent - which fails the build, which is the loudest place
 * this can fail without taking production down.
 *
 * The logger is injectable for one reason: the first run of these tests
 * printed their own fixtures into the Vercel build log five times over,
 * directly above the report a human is meant to read. A test should not be
 * able to shout over the thing it is testing.
 */
export function assertEnv(
  env: Record<string, string | undefined>,
  log: (message: string) => void = console.log
): EnvReport {
  const report = inspectEnv(env);
  log(formatEnvReport(report));
  if (!report.ok)
    throw new Error(
      "ATLAS env check failed: " +
        report.missingRequired.map((s) => s.name).join(", ") +
        " missing. Set them in Vercel (or .env.local) and build again."
    );
  return report;
}
