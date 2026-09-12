/**
 * Regenerate .env.example from ENV_SPEC in src/lib/env.ts (the single source
 * of truth the build gate validates against). Keeps the example in sync so a
 * fresh deploy documents every var — including the consequential switches
 * (SELF_EDIT_ENABLED, ATLAS_AUTOPILOT, OWNER_SMS_GATEWAY) the old hand-written
 * example omitted.
 *
 *   node scripts/gen-env-example.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";

const src = readFileSync("src/lib/env.ts", "utf8");
const arrStart = src.indexOf("[", src.indexOf("ENV_SPEC"));
const arrEnd = src.indexOf("\n];", arrStart);
const body = src.slice(arrStart, arrEnd);

const re =
  /\{\s*name:\s*"([^"]+)",\s*level:\s*"([^"]+)",\s*why:\s*"((?:[^"\\]|\\.)*)"(?:,\s*fallback:\s*"((?:[^"\\]|\\.)*)")?/g;
const rows = [];
let m;
while ((m = re.exec(body)))
  rows.push({
    name: m[1],
    level: m[2],
    why: m[3].replace(/\\"/g, '"'),
    fallback: m[4] ? m[4].replace(/\\"/g, '"') : undefined,
  });

const groups = { required: [], expected: [], optional: [] };
for (const r of rows) (groups[r.level] || groups.optional).push(r);

const banner = [
  "# A.T.L.A.S. environment variables",
  "# Auto-generated from src/lib/env.ts (the single source of truth).",
  "# Regenerate with: node scripts/gen-env-example.mjs  — do not hand-edit.",
  "#",
  "#   required = the build FAILS without it (missing = broken or silently wrong site)",
  "#   expected = a whole feature is off without it; the site still runs",
  "#   optional = a knob with a safe code default",
  "",
].join("\n");

const block = (title, arr) => {
  let s = "\n# == " + title + " ==\n";
  for (const r of arr) {
    s += "# " + r.why + (r.fallback ? "  (default: " + r.fallback + ")" : "") + "\n";
    s += r.name + "=\n";
  }
  return s;
};

let out = banner;
out += block("required", groups.required);
out += block("expected (features go dark without these)", groups.expected);
out += block("optional (safe defaults)", groups.optional);
writeFileSync(".env.example", out);
console.log(
  `wrote .env.example: ${rows.length} vars (${groups.required.length} required, ${groups.expected.length} expected, ${groups.optional.length} optional)`
);
