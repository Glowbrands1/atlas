import { describe, it, expect } from "vitest";
import { CSP, CSP_DIRECTIVES, CSP_BROWSER_ORIGINS } from "../csp";

/**
 * The CSP is the one header whose failure mode is SILENT: get connect-src
 * wrong and ATLAS goes mute mid-call with nothing in any log anyone would think
 * to read. It is also, today, report-only - which is a fact worth asserting,
 * so that promoting it to enforced is a deliberate act that breaks a test and
 * has to be acknowledged, not a line someone edits by accident.
 */

const directive = (name: string): string => {
  const hit = CSP_DIRECTIVES.find((d) => d === name || d.startsWith(name + " "));
  if (!hit) throw new Error("no such directive: " + name);
  return hit;
};

describe("CSP", () => {
  it("serialises as semicolon-separated directives with no trailing separator", () => {
    expect(CSP).toBe(CSP_DIRECTIVES.join("; "));
    expect(CSP.endsWith(";")).toBe(false);
    expect(CSP).not.toContain(";;");
  });

  it("declares every directive exactly once", () => {
    const names = CSP_DIRECTIVES.map((d) => d.split(" ")[0]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("locks down the four that matter most", () => {
    expect(directive("default-src")).toBe("default-src 'self'");
    expect(directive("object-src")).toBe("object-src 'none'");
    expect(directive("frame-ancestors")).toBe("frame-ancestors 'none'");
    expect(directive("base-uri")).toBe("base-uri 'self'");
  });

  /**
   * Both browser-side connections, named. src/lib/realtime.ts POSTs the WebRTC
   * offer to api.openai.com; src/lib/agents.ts opens a socket to the signed
   * ElevenLabs url, a host that appears nowhere else in the repo because it is
   * handed to the client at runtime. Drop either and voice dies silently.
   */
  it("permits exactly the two origins the browser actually opens", () => {
    const connect = directive("connect-src");
    for (const origin of CSP_BROWSER_ORIGINS) expect(connect).toContain(origin);
    expect(connect.split(" ").slice(1)).toEqual([
      "'self'",
      ...CSP_BROWSER_ORIGINS,
    ]);
  });

  it("keeps the report sink wired up in both the old and new reporting APIs", () => {
    expect(directive("report-uri")).toBe("report-uri /api/csp-report");
    expect(directive("report-to")).toBe("report-to csp-endpoint");
  });

  /**
   * script-src 'unsafe-inline' is deliberate: Next's App Router inlines its
   * RSC bootstrap payload. Removing it means per-request nonces (queue item
   * 31). When that lands, this test is the thing that says so out loud.
   */
  it("records that 'unsafe-inline' is still present in script-src and style-src", () => {
    expect(directive("script-src")).toContain("'unsafe-inline'");
    expect(directive("style-src")).toContain("'unsafe-inline'");
  });

  it("never allows a wildcard source anywhere", () => {
    for (const d of CSP_DIRECTIVES) {
      expect(d.split(" ").slice(1)).not.toContain("*");
      expect(d).not.toContain(" data: *");
    }
  });

  /**
   * upgrade-insecure-requests must stay OUT while the policy is report-only:
   * the browser ignores it there and logs a console error on every page load.
   * If someone promotes the policy to enforced and wants it back, that is a
   * deliberate edit that has to change this test too.
   */
  it("does not carry upgrade-insecure-requests in the report-only policy", () => {
    expect(CSP).not.toContain("upgrade-insecure-requests");
  });
});
