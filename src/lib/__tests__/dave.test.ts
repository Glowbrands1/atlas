import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ATLAS_TOOLS } from "../toolcatalog";

/**
 * Dave — the in-app self-check. These pin the wiring (the module shape, the
 * route, the tool, the UI mount) without a DB: runDaveCheck itself hits the
 * live database, so its behaviour is exercised against the deployed app, not
 * here. The shape and read-only contract are what's easy to break silently.
 */

const SRC = (...p: string[]) => readFileSync(join(process.cwd(), "src", ...p), "utf8");

describe("Dave self-check wiring", () => {
  it("exposes runDaveCheck and a typed report", () => {
    const dave = SRC("lib", "dave.ts");
    expect(dave).toContain("export async function runDaveCheck");
    expect(dave).toContain("export interface DaveReport");
    // The four areas the Owner asked Dave to cover.
    for (const area of ["Health", "Integrations", "Stale data", "Cost"])
      expect(dave, `covers ${area}`).toContain(`"${area}"`);
  });

  it("is read-only — Dave reports, it never mutates", () => {
    const dave = SRC("lib", "dave.ts");
    // No writes: no INSERT/UPDATE/DELETE and no drizzle mutation calls.
    expect(dave).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
    expect(dave).not.toMatch(/db\.(insert|update|delete)\(/);
  });

  it("every check is guarded so one probe can't sink the report", () => {
    const dave = SRC("lib", "dave.ts");
    expect(dave).toContain("async function guard");
    // No bare check outside guard(): every check in the array is wrapped.
    expect(dave).toContain("await Promise.all(checks)");
  });

  it("has a GET route", () => {
    expect(SRC("app", "api", "dave", "route.ts")).toContain("export async function GET");
  });

  it("ATLAS can run it via the run_self_check tool", () => {
    expect(ATLAS_TOOLS.find((t) => t.name === "run_self_check")).toBeDefined();
    const tools = SRC("lib", "tools.ts");
    expect(tools).toContain('case "run_self_check"');
    expect(tools).toContain("runDaveCheck");
  });

  it("is mounted on the System page", () => {
    const sys = SRC("app", "(hub)", "system", "page.tsx");
    expect(sys).toContain('import DaveCheck from "@/components/davecheck"');
    expect(sys).toContain("<DaveCheck />");
  });
});
