import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

/**
 * a.50 - ATLAS's first test harness.
 *
 * The rating in claude/rate-s43.md scored testing 3/10 against a plain fact:
 * zero test files, zero CI, and a 15-gate check that runs only against
 * production, after the fact. s42 is the proof of what that costs - 15/15
 * passed twice on a release carrying a high-impact defect, because no gate
 * executed the path the defect was in.
 *
 * The rule this harness follows: test the places where a bug is SILENT.
 * Cache breakpoint placement, the CSP directive list, pricing arithmetic and
 * provider selection all fail without throwing, without failing a gate and
 * without appearing on any status page. Those come first; the loud failures
 * can wait for the build.
 */
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  // a.81 - component tests are .tsx and transform with the automatic JSX
  // runtime. Declared here rather than inherited from tsconfig.json, because
  // Next rewrites the "jsx" setting there on its own schedule and the suite
  // should not silently depend on a file another tool edits.
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    // Explicit imports in every test file, so nothing depends on ambient
    // globals that tsc and eslint would then have to be taught about.
    globals: false,
    include: ["src/**/__tests__/**/*.test.{ts,tsx}"],
    // a.70 - coverage has never been measured in this project, so "411 tests"
    // was a count of tests and not a claim about the code. It is measured on
    // every build now and printed into the build log. No threshold is set on
    // purpose: a number that fails the build invites people to write tests
    // that raise it, and the rule this harness follows is to test the places
    // where a bug is SILENT, which is not the same as the places that are
    // cheapest to cover.
    coverage: {
      provider: "v8",
      reporter: ["text"],
      // Count files nothing imports. Without this, coverage reports only what
      // the suite already touches and flatters itself.
      all: true,
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/__tests__/**", "src/**/*.d.ts", "src/db/schema.ts"],
    },
  },
});
