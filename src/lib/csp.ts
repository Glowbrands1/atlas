/**
 * a.37 - Content-Security-Policy, REPORT-ONLY. a.50 moved it out of
 * src/proxy.ts so it can be asserted in a unit test without importing the
 * Next runtime; the directive list and its order are unchanged.
 *
 * Until a.37 ATLAS shipped no CSP at all: no header, no <meta>, not even
 * report-only, while Acme and Orion both carry `default-src 'self'`.
 * Nothing caught it because the deep check's `headers` gate tests frame,
 * sniff, referrer and permissions policy and never asks for a CSP.
 *
 * connect-src was derived by reading the source, not by guessing. Every
 * external API ATLAS talks to is called SERVER-side - ElevenLabs, Anthropic,
 * OpenAI, Google, Neon, Vercel, x.ai, DeepSeek, Mistral, GitHub - and so
 * needs no entry here. Exactly two connections leave the browser:
 *
 *   - src/lib/realtime.ts POSTs the WebRTC offer to https://api.openai.com
 *   - src/lib/agents.ts opens a WebSocket to the SIGNED url minted by
 *     /api/agents/token, which is wss://api.elevenlabs.io. That host appears
 *     nowhere in the repo because the url is handed to the client at runtime.
 *     Omit it and she goes mute with no error anyone would think to read.
 *
 * Getting either wrong kills the voice path silently, which is exactly why
 * this ships as Content-Security-Policy-Report-Only and not as the real
 * header. Promote it only after the report sink has been quiet under a real
 * voice call on both engines.
 *
 * `script-src 'unsafe-inline'` is deliberate and temporary. Next's App Router
 * inlines its RSC bootstrap payload, so removing it means per-request nonces -
 * a separate change with its own failure mode, and one report-only mode cannot
 * validate. Phase two, on evidence.
 */
export const CSP_DIRECTIVES = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "frame-src 'none'",
  "form-action 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "media-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "connect-src 'self' https://api.openai.com wss://api.elevenlabs.io",
  // upgrade-insecure-requests is deliberately ABSENT. The browser ignores it
  // in a report-only policy and logs a console error on every page load
  // saying so; and it has no job even when this is promoted to enforced,
  // because Vercel serves everything over HTTPS and every subresource is
  // same-origin HTTPS or one of the two HTTPS/WSS origins above. Re-adding it
  // buys nothing and puts the console error back.
  "report-to csp-endpoint",
  "report-uri /api/csp-report",
] as const;

export const CSP = CSP_DIRECTIVES.join("; ");

/**
 * s06 - which header the policy ships as.
 *
 * The file above argues, correctly, that the policy must stay REPORT-ONLY
 * until a real voice call has been watched to prove connect-src/script-src are
 * right, because a wrong directive kills voice silently. That argument is
 * about WHEN to promote, not about needing a code change to do it. This makes
 * the promotion a single environment variable:
 *
 *   CSP_ENFORCE unset / off  -> Content-Security-Policy-Report-Only  (default,
 *                               unchanged: the browser blocks nothing)
 *   CSP_ENFORCE on / true    -> Content-Security-Policy               (enforced)
 *
 * So the Owner flips it in the Vercel dashboard once the report sink is quiet,
 * with no deploy, and can flip it straight back the instant voice misbehaves.
 * (Removing script-src 'unsafe-inline' entirely still wants per-request
 * nonces - a separate change, noted in the directive block above.)
 */
export function cspEnforced(): boolean {
  const v = (process.env.CSP_ENFORCE ?? "").toLowerCase();
  return v === "on" || v === "true" || v === "1";
}

export function cspHeaderName(): string {
  return cspEnforced()
    ? "Content-Security-Policy"
    : "Content-Security-Policy-Report-Only";
}

/** The two hosts the BROWSER is allowed to open. Anything else is server-side. */
export const CSP_BROWSER_ORIGINS = [
  "https://api.openai.com",
  "wss://api.elevenlabs.io",
] as const;
