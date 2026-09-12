import { describe, it, expect } from "vitest";
import { SITES, DEFAULT_SITE, resolveSite, WANTED_HEADERS } from "../sites";

/**
 * a.61, item B4. The probe used to fetch a homepage and every asset it
 * references. That is a real check of a CDN and no check at all of an
 * application - and Acme serves a static homepage in front of the part
 * that holds children's medical records.
 */

describe("the table", () => {
  it("covers the three sites the Owner owns", () => {
    expect(Object.keys(SITES).sort()).toEqual(["acme", "atlas", "orion"]);
  });

  it("gives every site an https origin and a path to fetch", () => {
    for (const [name, s] of Object.entries(SITES)) {
      expect(s.origin, name).toMatch(/^https:\/\//);
      expect(s.origin.endsWith("/"), name + " origin must not end in a slash").toBe(false);
      expect(s.path.startsWith("/"), name).toBe(true);
    }
  });

  /** B4 itself. */
  it("probes the Acme application, not only its front door", () => {
    expect(SITES.acme.api).toContain("/api/health");
  });

  it("keeps every api path rooted, so origin + path is a real url", () => {
    for (const [name, s] of Object.entries(SITES))
      for (const p of s.api ?? []) expect(p.startsWith("/"), name + " " + p).toBe(true);
  });
});

describe("resolveSite", () => {
  it("takes the three real names", () => {
    for (const k of Object.keys(SITES)) expect(resolveSite(k)).toBe(k);
  });

  it("is not fussy about case or stray whitespace", () => {
    expect(resolveSite("ACME")).toBe("acme");
    expect(resolveSite("  Orion ")).toBe("orion");
  });

  /**
   * This runs on model-supplied input. It must never throw and never hand
   * back a key that is not in the table, because the next line indexes it.
   */
  it("falls back rather than throwing on anything else", () => {
    for (const bad of [undefined, null, "", "  ", "google.com", 42, {}, [], "__proto__", "constructor"])
      expect(resolveSite(bad), JSON.stringify(bad)).toBe(DEFAULT_SITE);
  });

  it("always returns a key the table actually has", () => {
    for (const bad of [undefined, "nope", "__proto__", 7])
      expect(SITES[resolveSite(bad)]).toBeTruthy();
  });
});

describe("the header list", () => {
  it("asks for the eight that matter, lowercased for header lookup", () => {
    expect(WANTED_HEADERS).toHaveLength(8);
    for (const h of WANTED_HEADERS) expect(h, h).toBe(h.toLowerCase());
    expect(WANTED_HEADERS).toContain("strict-transport-security");
    expect(WANTED_HEADERS).toContain("content-security-policy");
  });

  it("lists each header once", () => {
    expect(new Set(WANTED_HEADERS).size).toBe(WANTED_HEADERS.length);
  });
});
