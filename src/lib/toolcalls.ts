/**
 * a.86 - "show her hands" (the Owner's ask #2).
 *
 * When ATLAS uses a tool, the reply used to be the only evidence: a calendar
 * read of the wrong day looked exactly like a right one. From here every
 * tool call a turn makes is recorded beside the reply - what she called,
 * what she sent, and a short gist of what came back - and the chat shows it
 * as one collapsed line under the bubble, expandable to the details.
 *
 * The record is deliberately small: inputs are kept whole (they are what
 * she decided to do), results are trimmed to a gist (they can be 100 kB of
 * calendar JSON). Nothing here changes what the model sees.
 */

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
  /** first RESULT_GIST chars of what the tool returned */
  result: string;
  ok: boolean;
  ms: number;
}

export const RESULT_GIST = 400;

export function recordToolCall(
  name: string,
  input: Record<string, unknown>,
  output: string,
  ms: number
): ToolCall {
  let ok = true;
  try {
    const j = JSON.parse(output) as { ok?: unknown; error?: unknown };
    if (j && typeof j === "object" && (j.ok === false || j.error)) ok = false;
  } catch {
    // plain text - a tool that answered is a tool that worked
  }
  return {
    name,
    input: redactInput(input),
    result: output.length > RESULT_GIST ? output.slice(0, RESULT_GIST) + "…" : output,
    ok,
    ms: Math.max(0, Math.round(ms)),
  };
}

/** propose_edit carries whole files; keep the path, drop the body. */
function redactInput(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === "string" && v.length > 600) out[k] = v.slice(0, 600) + `… (${v.length} chars)`;
    else out[k] = v;
  }
  return out;
}

function str(v: unknown, max = 60): string {
  if (typeof v !== "string") return "";
  return v.length > max ? v.slice(0, max - 1) + "…" : v;
}

/**
 * One plain-English line per call, for the collapsed row. Past tense,
 * because by the time the Owner reads it, it happened.
 */
export function describeToolCall(c: Pick<ToolCall, "name" | "input" | "ok">): string {
  const i = c.input;
  const q = (s: string) => (s ? ` “${s}”` : "");
  let line: string;
  switch (c.name) {
    case "check_inbox":
      line = "Checked the inbox" + (i.account ? ` (${str(i.account)})` : "");
      break;
    case "add_schedule_event":
      line = "Added to calendar" + q(str(i.title));
      break;
    case "update_schedule_event":
      line = "Changed a calendar event" + q(str(i.title));
      break;
    case "delete_schedule_event":
      line = "Removed a calendar event" + q(str(i.title ?? i.id));
      break;
    case "remember_fact":
      line = "Remembered" + q(str(i.content, 80));
      break;
    case "queue_message":
      line =
        (i.channel === "text" ? "Texted" : "Emailed") +
        (i.to ? ` ${str(i.to)}` : " you") +
        q(str(i.subject ?? i.body, 50));
      break;
    case "upsert_project":
      line = "Updated project" + q(str(i.name));
      break;
    case "add_project_entry":
      line = "Added a project note" + q(str(i.project ?? i.name));
      break;
    case "list_project_entries":
      line = "Read project notes" + q(str(i.project ?? i.name));
      break;
    case "update_project_entry":
      line = "Edited a project note";
      break;
    case "delete_project_entry":
      line = "Deleted a project note";
      break;
    case "upsert_scheduled_prompt":
      line = "Set a standing task" + q(str(i.name));
      break;
    case "consult_council":
      line = "Consulted the council";
      break;
    case "pc_status":
      line = "Checked the PC helper";
      break;
    case "pc_files":
      line = `PC files: ${str(i.op ?? i.action)} ${str(i.path, 70)}`.trim();
      break;
    case "pc_browser":
      line = `PC browser: ${str(i.op ?? i.action)} ${str(i.url, 70)}`.trim();
      break;
    case "pc_run":
      line = "Ran on the PC" + q(str(i.command ?? i.script, 80));
      break;
    case "pc_screenshot":
      line = "Took a screenshot of the PC";
      break;
    case "pc_kill":
      line = "Stood the PC helper down";
      break;
    case "run_diagnostics":
      line = "Ran diagnostics";
      break;
    case "site_health":
      line = "Checked site health" + q(str(i.site ?? i.url));
      break;
    case "list_own_files":
      line = "Listed her own source files";
      break;
    case "read_own_file":
      line = "Read her own source" + q(str(i.path, 70));
      break;
    case "propose_edit":
      line = "Proposed an edit to" + q(str(i.path ?? i.filename, 70));
      break;
    case "ship_preview":
      line = "Shipped the preview";
      break;
    default:
      line = c.name.replace(/_/g, " ");
  }
  return c.ok ? line : line + " — failed";
}
