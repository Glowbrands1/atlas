import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { labelFor, PERSONAL_EMAIL, WORK_EMAIL } from "../accounts";

/**
 * The starter kit's placeholder addresses, and the two bugs they caused.
 *
 * Neither bug raises an error, which is why they need a test rather than a
 * reading. Both would have been found only by connecting a real account and
 * then noticing the page still said "Connect".
 */

const SRC = (...p: string[]) => readFileSync(join(process.cwd(), "src", ...p), "utf8");

describe("the Owner's own addresses", () => {
  it("are well-formed addresses (placeholders until the new owner sets NEXT_PUBLIC_OWNER_*_EMAIL)", () => {
    for (const a of [PERSONAL_EMAIL, WORK_EMAIL]) {
      expect(a).toMatch(/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i);
      expect(a.length).toBeGreaterThan(5);
      expect(a).toContain("@");
    }
    expect(PERSONAL_EMAIL).not.toBe(WORK_EMAIL);
  });
});

describe("labelFor", () => {
  it("matches the work address whole, not as a substring", () => {
    expect(labelFor(WORK_EMAIL)).toBe("work");
    expect(labelFor(PERSONAL_EMAIL)).toBe("personal");
  });

  it("ignores case and surrounding space, as Google's casing need not match ours", () => {
    expect(labelFor(`  ${WORK_EMAIL.toUpperCase()}  `)).toBe("work");
  });

  it("calls anything unrecognised personal rather than guessing work", () => {
    // The safe direction: a stray account must not claim to be the work one.
    expect(labelFor("someone.else@gmail.com")).toBe("personal");
    expect(labelFor("")).toBe("personal");
  });

  it("does not match a look-alike that merely CONTAINS the work address", () => {
    // The exact shape of the original bug, inverted.
    expect(labelFor(`not-${WORK_EMAIL}`)).toBe("personal");
  });
});

describe("the two call sites that used the placeholder", () => {
  it("the OAuth callback derives the label instead of substring-testing", () => {
    const cb = SRC("app", "api", "google", "callback", "route.ts");
    expect(cb).toContain("labelFor(email)");
    // The kit's test. No real address satisfies it, so every account —
    // the work one included — was stored as "personal".
    expect(cb).not.toMatch(/email\.includes\(\s*"owner\.work"\s*\)/);
  });

  it("the Integrations room matches a connected account by LABEL, not address", () => {
    const view = SRC("app", "(hub)", "settings", "integrations", "integrations-view.tsx");
    expect(view).toContain("a.label === t.key");
    // Matching on the address is what left the tile reading "Connect"
    // forever while the account was connected and syncing.
    expect(view).not.toContain("a.email === t.hint");
  });

  it("ATLAS's identity prompt no longer states a fake address as fact", () => {
    const atlas = SRC("lib", "atlas.ts");
    expect(atlas).not.toContain("owner.work@example.com");
    expect(atlas).not.toContain("owner.personal@example.com");
    expect(atlas).toContain("${WORK_EMAIL}");
  });
});
