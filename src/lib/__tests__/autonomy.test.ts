import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AUTONOMOUS_HELD_TOOLS, autopilotOn, ATLAS_TOOLS } from "../toolcatalog";

/**
 * The Owner asked that automations not do anything without their permission.
 *
 * The pulse cron runs standing prompts through the SAME full tool loop the
 * chat box uses, so without a gate a 6 AM automation could write their calendar,
 * run PowerShell on their PC, or edit code — restrained only by the system
 * prompt. These tests pin the code gate that now holds those actions back in
 * an autonomous context unless they have turned autopilot on.
 */

const SRC = (...p: string[]) => readFileSync(join(process.cwd(), "src", ...p), "utf8");

describe("which tools an automation may not use on its own", () => {
  it("holds every acting/irreversible tool", () => {
    for (const t of [
      "add_schedule_event", "update_schedule_event", "delete_schedule_event",
      "pc_run", "pc_files", "pc_browser", "pc_screenshot", "pc_kill",
      "propose_edit", "ship_preview", "upsert_scheduled_prompt",
    ])
      expect(AUTONOMOUS_HELD_TOOLS.has(t), `${t} must be held`).toBe(true);
  });

  it("does NOT hold reads, memory, or the outbox-gated message tool", () => {
    // These are what keep the morning brief working: read the calendar, think,
    // remember, and notify the Owner. queue_message already holds third-party
    // mail in the outbox (messaging.ts), so it is safe to leave available.
    for (const t of [
      "site_health", "list_own_files", "read_own_file", "list_project_entries",
      "run_diagnostics", "check_inbox", "consult_council", "pc_status",
      "remember_fact", "queue_message",
    ])
      expect(AUTONOMOUS_HELD_TOOLS.has(t), `${t} must stay available`).toBe(false);
  });

  it("every held tool is a real tool in the catalog (no dead entries)", () => {
    const known = new Set(ATLAS_TOOLS.map((t) => t.name));
    for (const t of AUTONOMOUS_HELD_TOOLS)
      expect(known.has(t), `${t} is not a real tool`).toBe(true);
  });

  it("autopilot is OFF unless the env says exactly 'on'", () => {
    const save = process.env.ATLAS_AUTOPILOT;
    try {
      delete process.env.ATLAS_AUTOPILOT;
      expect(autopilotOn()).toBe(false);
      process.env.ATLAS_AUTOPILOT = "true"; // not the magic word
      expect(autopilotOn()).toBe(false);
      process.env.ATLAS_AUTOPILOT = "ON";
      expect(autopilotOn()).toBe(false); // case-sensitive on purpose
      process.env.ATLAS_AUTOPILOT = "on";
      expect(autopilotOn()).toBe(true);
    } finally {
      if (save === undefined) delete process.env.ATLAS_AUTOPILOT;
      else process.env.ATLAS_AUTOPILOT = save;
    }
  });
});

describe("the gate is actually wired, not just defined", () => {
  it("atlasRespond takes an autonomous flag and holds tools when it is set", () => {
    const atlas = SRC("lib", "atlas.ts");
    expect(atlas).toContain("autonomous = false");
    expect(atlas).toContain("const holdActions = autonomous && !autopilotOn()");
    expect(atlas).toContain("AUTONOMOUS_HELD_TOOLS.has(name)");
  });

  it("the pulse cron calls atlasRespond in autonomous mode", () => {
    const pulse = SRC("app", "api", "pulse", "route.ts");
    // The last positional arg to the pulse's atlasRespond call is `true`.
    expect(pulse).toMatch(/atlasRespond\([\s\S]*?,\s*true\s*\)/);
  });

  it("project auto-repair does not apply on its own unless autopilot is on", () => {
    const pr = SRC("lib", "projrepair.ts");
    expect(pr).toContain("const doApply = opts.apply ?? (process.env.ATLAS_AUTOPILOT === \"on\")");
    // When autopilot is off, an auto-fixable issue takes the hold branch and
    // is queued instead of applied; the row is inserted 'queued', not 'planned'.
    expect(pr).toContain('if (p.mode === "auto" && !doApply)');
    expect(pr).toContain('p.mode === "auto" && doApply ? "planned" : "queued"');
  });
});
