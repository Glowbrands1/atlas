/**
 * a.61, item B4 - the three live sites site_health probes, and what counts
 * as reaching each one.
 *
 * B4: "add /api/health to site_health's acme entry, so the probe reports
 * on the application and not just the front door." The probe fetched the
 * homepage and every asset it references, which proves the CDN is serving
 * files. Acme's homepage is static, so all of that stays green while the
 * application behind it is dead - and Acme's application is the part that
 * holds the records that matter.
 *
 * acme.example.com/api/health answers with store and configured state, which is
 * the difference between "the door is open" and "the building has power".
 *
 * Pulled out of the tools.ts switch so the table can be asserted without a
 * network call - the same reason cache.ts, csp.ts and toolcatalog.ts moved.
 */

export interface SiteProbe {
  origin: string;
  /** The page to fetch, hash and sweep for assets. */
  path: string;
  /**
   * Application endpoints to call as well. These are expected to answer
   * JSON; the probe reports the parsed body when they do, so a site that is
   * serving its homepage from cache while its backend is down still reads
   * as broken.
   */
  api?: string[];
}

/**
 * Where ATLAS actually lives. Every self-referential link - the morning SMS,
 * the watch digest, the uptime probe's user-agent - reads this rather than
 * carrying its own copy, so moving to a custom domain is one edit.
 *
 * Overridable by env for preview deploys; the default is the real production
 * deployment, not a placeholder, because a wrong-but-plausible URL in an SMS
 * is worse than an obvious one.
 */
export const ATLAS_ORIGIN =
  process.env.ATLAS_ORIGIN ?? "https://your-atlas.vercel.app";

export const SITES: Record<string, SiteProbe> = {
  // acme and orion are placeholder slots inherited from the starter kit -
  // no such sites exist yet, so they read DOWN until they point somewhere
  // real or are deleted. Left in deliberately: they are the shape the Owner
  // fills when they have other projects to watch.
  acme: {
    origin: "https://acme.example.com",
    path: "/",
    api: ["/api/health"],
  },
  orion: { origin: "https://orion.example.com", path: "/" },
  // ATLAS rebuilds on every release, so for her the header set and the asset
  // sweep are the signal and a changed hash is expected, not a finding.
  atlas: { origin: ATLAS_ORIGIN, path: "/login" },
};

/** The one site that actually exists, so an unrecognised key lands somewhere real. */
export const DEFAULT_SITE = "atlas";

/**
 * Never throws and never returns a key that is not in the table.
 *
 * hasOwnProperty rather than truthiness, and a test is the reason. The
 * original read SITES[key] ? key : DEFAULT_SITE, which is true for
 * "__proto__" - every object inherits one - so resolveSite("__proto__")
 * returned "__proto__", and the next line read .origin off
 * Object.prototype and fetched the string "undefined/".
 *
 * This runs on whatever the model emitted. a.56 validates tool inputs
 * against their declared schema, and site was declared as a free string,
 * so nothing upstream would have caught it. It is declared as an enum now
 * as well - both, because the enum tells the model and this stops the
 * value.
 */
export function resolveSite(raw: unknown): string {
  const key = String(raw ?? DEFAULT_SITE).toLowerCase().trim();
  return Object.prototype.hasOwnProperty.call(SITES, key) ? key : DEFAULT_SITE;
}

/** The security headers every one of the Owner's sites is checked for. */
export const WANTED_HEADERS = [
  "strict-transport-security",
  "content-security-policy",
  "cross-origin-embedder-policy",
  "cross-origin-opener-policy",
  "x-frame-options",
  "x-robots-tag",
  "referrer-policy",
  "permissions-policy",
];
