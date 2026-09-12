/**
 * Every tool ATLAS can call, and the exact input schema each one declares.
 *
 * Extracted from tools.ts in a.56 for item E1. The declarations are the
 * schemas handed to the model AND, since a.56, the schemas the server
 * enforces on the way back in - see toolschemas.ts. Keeping them in a file
 * with no database, no GitHub client and no Next runtime behind it is what
 * lets the tests assert against the real catalog rather than a copy that can
 * drift from it. Same reason cache.ts and csp.ts were extracted in a.50.
 *
 * tools.ts re-exports ATLAS_TOOLS and ToolDef, so no other import site changed.
 */
import { MEMORY_CATEGORIES } from "./categories";

export interface ToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export const ATLAS_TOOLS: ToolDef[] = [
  {
    name: "list_own_files",
    description:
      "List every file in ATLAS's own source repository (the code running this website).",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "read_own_file",
    description:
      "Read one file from ATLAS's own source repository. Use before editing anything.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "repo path, e.g. src/app/page.tsx" },
        ref: { type: "string", description: "branch (default main)" },
      },
      required: ["path"],
    },
  },
  {
    name: "propose_edit",
    description:
      "Commit a proposed change to ATLAS's own website on the atlas/preview branch and deploy a live preview for the Owner to look at. Provide the COMPLETE new content of each changed file. Never call this with partial file contents. Changes do NOT go live until the Owner approves and ship_preview is called.",
    input_schema: {
      type: "object",
      properties: {
        summary: { type: "string", description: "one-line description of the change" },
        files: {
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { type: "string" },
              content: { type: "string", description: "complete new file content" },
            },
            required: ["path", "content"],
          },
        },
      },
      required: ["summary", "files"],
    },
  },
  {
    name: "ship_preview",
    description:
      "Merge the atlas/preview branch into main and deploy to production. ONLY call this when the Owner has EXPLICITLY approved the current preview in this conversation (e.g. 'ship it', 'deploy it', 'looks good, go live'). Never call it preemptively.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "remember_fact",
    description:
      "Store one durable fact in ATLAS's long-term memory. Use when the Owner shares something worth remembering permanently (a preference, a person, a decision, a habit). One self-contained sentence per fact.",
    input_schema: {
      type: "object",
      properties: {
        content: { type: "string", description: "single self-contained sentence" },
        category: {
          type: "string",
          enum: [...MEMORY_CATEGORIES],
        },
        importance: { type: "integer", minimum: 1, maximum: 5 },
      },
      required: ["content"],
    },
  },
  {
    name: "upsert_project",
    description:
      "Create a project or update an existing one (matched by name, case-insensitive). Only the provided fields change. Use for new projects the Owner mentions and for status/summary updates.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        status: {
          type: "string",
          enum: ["active", "paused", "completed", "archived"],
        },
        summary: { type: "string", description: "one-line summary" },
        details: { type: "string", description: "longer-form context" },
      },
      required: ["name"],
    },
  },
  {
    name: "add_project_entry",
    description:
      "Append a note, update, decision, or task to a project's timeline (project matched by name, case-insensitive).",
    input_schema: {
      type: "object",
      properties: {
        project: { type: "string", description: "project name" },
        kind: { type: "string", enum: ["note", "decision", "update", "task"] },
        content: { type: "string" },
      },
      required: ["project", "content"],
    },
  },
  {
    name: "list_project_entries",
    description:
      "List recent entries in a project's timeline with their ids (newest first). Use to find an entry's id before update_project_entry or delete_project_entry.",
    input_schema: {
      type: "object",
      properties: {
        project: { type: "string", description: "project name" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["project"],
    },
  },
  {
    name: "update_project_entry",
    description:
      "Rewrite an existing project entry's content (and optionally its kind) by id. Use list_project_entries to find the id.",
    input_schema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        content: { type: "string", description: "the full replacement text" },
        kind: { type: "string", enum: ["note", "decision", "update", "task"] },
      },
      required: ["id", "content"],
    },
  },
  {
    name: "delete_project_entry",
    description:
      "Permanently remove a project entry by id. Only when the Owner asks to delete or clean up project notes.",
    input_schema: {
      type: "object",
      properties: { id: { type: "integer" } },
      required: ["id"],
    },
  },
  {
    name: "add_schedule_event",
    description:
      "Add an event to the Owner's REAL Google Calendar (their personal account's primary calendar by default; set account:'work' for the work account). Also appears in the hub instantly. Times are ISO 8601 with offset (the Owner is America/Chicago, CDT = -05:00, CST = -06:00), e.g. 2026-08-20T10:00:00-05:00.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string" },
        startsAt: { type: "string", description: "ISO 8601 datetime" },
        endsAt: { type: "string", description: "ISO 8601 datetime (optional, defaults to 1h after start)" },
        notes: { type: "string" },
        recurrence: { type: "string", enum: ["daily", "weekly", "monthly"] },
        account: {
          type: "string",
          enum: ["personal", "work"],
          description: "which Google account's calendar (default personal)",
        },
      },
      required: ["title", "startsAt"],
    },
  },
  {
    name: "update_schedule_event",
    description:
      "Edit an existing calendar event (reschedule, rename, change notes). If it came from Google Calendar the change is made there too. Identify the event by id (from the calendar/today data) or by title (must match exactly one upcoming event).",
    input_schema: {
      type: "object",
      properties: {
        id: { type: "integer", description: "schedule event id, if known" },
        title_match: {
          type: "string",
          description: "find the event by (partial) title among upcoming events — used when id is unknown",
        },
        title: { type: "string", description: "new title" },
        startsAt: { type: "string", description: "new ISO 8601 start" },
        endsAt: { type: "string", description: "new ISO 8601 end" },
        notes: { type: "string", description: "new notes" },
      },
    },
  },
  {
    name: "delete_schedule_event",
    description:
      "Cancel/delete a calendar event. If it came from Google Calendar it is deleted there too. Identify by id or by title_match (must match exactly one upcoming event). Confirm with the Owner before deleting anything they didn't just ask you to remove.",
    input_schema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        title_match: { type: "string" },
      },
    },
  },
  {
    name: "pc_status",
    description:
      "Check whether the Owner's PC helper is connected right now (and how long ago it last checked in). Use before telling them something on their computer cannot be done.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "pc_files",
    description:
      "Work with the files on the Owner's own Windows PC: list a folder, read a file, or write/append one. Paths may use ~ or %USERPROFILE% for their home folder, and either slash direction. The Owner granted free rein here - just do what they ask and confirm briefly.",
    input_schema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "read", "write"] },
        path: { type: "string", description: "e.g. ~/Downloads, C:\\Users\\YOUR-USER\\Desktop, or ~/Desktop/notes.txt" },
        content: { type: "string", description: "for write" },
        append: { type: "boolean", description: "append instead of overwrite" },
      },
      required: ["action", "path"],
    },
  },
  {
    name: "pc_browser",
    description:
      "Drive Google Chrome or Microsoft Edge on the Owner's Windows PC: list open tabs, get the active tab, open a URL, read the visible text of the page they are looking at, or run JavaScript on it. This is how you see what they are working on in the browser. Needs the browser started once with --remote-debugging-port; if it is not, the tool says so plainly.",
    input_schema: {
      type: "object",
      properties: {
        app: { type: "string", enum: ["chrome", "edge"], description: "default chrome" },
        action: { type: "string", enum: ["tabs", "active", "open", "text", "js"] },
        url: { type: "string", description: "for open" },
        js: { type: "string", description: "for js" },
      },
      required: ["action"],
    },
  },
  {
    name: "pc_run",
    description:
      "Run something on the Owner's Windows PC. Use command: for a one-liner and script: for a multi-line PowerShell script - both run in PowerShell as the Owner. Use for anything the other PC tools do not cover: opening apps, moving files in bulk, reading system settings. PowerShell cmdlets (Get-ChildItem, Copy-Item, Start-Process) are the native idiom here; cmd.exe builtins work too.",
    input_schema: {
      type: "object",
      properties: {
        command: { type: "string", description: "a single PowerShell command line, run as the Owner" },
        script: { type: "string", description: "multi-line PowerShell script source" },
      },
    },
  },
  {
    name: "pc_screenshot",
    description:
      "Capture the Owner's screen so you can see what they see. Returns PNG bytes; describe what is on screen rather than reading raw data back to them.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "pc_kill",
    description:
      "Stand the PC helper down (sets the OFF kill-file). Use when the Owner asks you to stop touching their computer. They resume it by deleting %USERPROFILE%\\.atlas-helper\\OFF.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "run_diagnostics",
    description:
      "Run a live health check across ATLAS\u0027s own systems: app version, database, model providers, realtime voice token minting, the GitHub self-edit bridge, the deploy hook, and key runtime voice settings. Use when the Owner asks whether everything is working, when something seems broken, or before proposing a fix to your own code. Read-only and safe to run any time.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "check_inbox",
    description:
      "Read the unread email waiting in the Owner's Gmail inboxes (both accounts, metadata + snippet only — read-only, nothing is opened or marked). Use when the Owner asks about their email, and in morning briefs to flag what needs attention.",
    input_schema: {
      type: "object",
      properties: {
        max: {
          type: "integer",
          description: "max messages per account (default 12)",
            minimum: 1,
            maximum: 25,
        },
      },
    },
  },
  {
    name: "queue_message",
    description:
      "Send or queue an email/text. Messages to THE OWNER THEMSELVES (their own emails or their phone) send immediately — use freely for notifications they ask for. Messages to ANYONE ELSE are queued as pending and wait for the Owner's approval on the Messages page — tell the Owner that's where it's waiting. channel: 'text' = the Owner's phone; 'email-personal' / 'email-work' = which of the Owner's Gmail accounts SENDS it; set 'to' for any other recipient (defaults to the Owner themselves).",
    input_schema: {
      type: "object",
      properties: {
        channel: { type: "string", enum: ["text", "email-personal", "email-work"] },
        to: {
          type: "string",
          description:
            "recipient email address (omit to send to the Owner themselves on the chosen channel)",
        },
        subject: { type: "string", description: "email subject (ignored for texts)" },
        body: { type: "string", description: "message body (keep texts under ~400 chars)" },
      },
      required: ["channel", "body"],
    },
  },
  {
    name: "consult_council",
    description:
      "Convene ATLAS's council on a hard question or big decision: seats state independent positions, then debate each other across ATLAS-chaired discussion rounds — ATLAS sets the agenda between rounds and closes with a synthesis (outside AI models hold the seats when keys are configured, otherwise ATLAS's internal Analyst/Skeptic/Visionary seats). A full session takes a few minutes. The full deliberation appears on the Learning page. Use when the Owner asks for the council or when a decision is genuinely weighty.",
    input_schema: {
      type: "object",
      properties: {
        question: { type: "string", description: "the question to deliberate, with enough context to stand alone" },
      },
      required: ["question"],
    },
  },
  {
    name: "upsert_scheduled_prompt",
    description:
      "Create or update (matched by name) a standing scheduled prompt — a task ATLAS runs automatically on a cadence (the pulse runs daily around 6:00 AM Central). Example: a 'Morning brief' that runs daily.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        prompt: {
          type: "string",
          description: "the instruction ATLAS executes on each run",
        },
        cadence: { type: "string", enum: ["daily", "weekly", "monthly"] },
        enabled: { type: "boolean" },
      },
      required: ["name", "prompt", "cadence"],
    },
  },
  {
    name: "site_health",
    description:
      "Read-only health probe of one of the Owner's own live sites (acme | orion | atlas). Fetches the page plus every asset it references and returns each status code, the SHA-256 and byte length of the body, the security headers, and whether the passkey sign-in strings are still present. Writes nothing and deploys nothing. It needs no repo, no source tree and no PC helper. For atlas it probes the sign-in page; ATLAS rebuilds on every release, so for atlas the header set and the asset sweep are the signal and a changed SHA is expected, not a finding.",
    input_schema: {
      type: "object",
      properties: {
        site: { type: "string", enum: ["acme", "orion", "atlas"] },
      },
      required: ["site"],
    },
  },
  {
    name: "run_self_check",
    description:
      "Run Dave — ATLAS's own fast self-check — and get a health report covering health, integrations, stale data and cost. Use when the Owner asks you to 'check yourself', 'run a self-check', 'run Dave', 'is everything working', or whether anything is broken, stale, or off. Returns a verdict, a 0-100 score and per-item findings; tell them the notable ones in your own words, don't read the JSON.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "add_todo",
    description:
      "Add an item to the Owner's priorities / to-do list (the one on their Today tab). Use when they say things like 'add ___ to my list', 'remind me to ___', or 'put ___ on my to-dos'. One item per call; keep the text short and in their own words.",
    input_schema: {
      type: "object",
      properties: {
        text: { type: "string", description: "the item, in a few words" },
      },
      required: ["text"],
    },
  },
  {
    name: "list_todos",
    description:
      "Read the Owner's priorities / to-do list — open items and recently completed ones. Use when they ask what's on their list or their plate, and when writing the morning brief so it can mention what's still open.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "weekly_digest",
    description:
      "Build the Owner's week-in-review and week-ahead digest, as facts: their OWN calendar for the past 7 and next 7 days day by day (shared calendars listed separately — they are not theirs), what ATLAS learned about them this week, to-dos they completed and what's still open, and which automations ran. Read-only. Always call it first when writing the Sunday (Sunday) weekly brief, and whenever they ask how their week went or what their coming week looks like.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "complete_todo",
    description:
      "Check off (or un-check) one item on the Owner's to-do list by its id, which you get from list_todos. Use when they say they're done something.",
    input_schema: {
      type: "object",
      properties: {
        id: { type: "number", description: "the item id from list_todos" },
        done: { type: "boolean", description: "true to check off, false to re-open; defaults true" },
      },
      required: ["id"],
    },
  },
  {
    name: "remove_todo",
    description:
      "Delete one item from the Owner's to-do list by its id (from list_todos). Use when they ask to remove or clear an item. Deletion is permanent, so only on a clear request.",
    input_schema: {
      type: "object",
      properties: {
        id: { type: "number", description: "the item id from list_todos" },
      },
      required: ["id"],
    },
  },
];

/**
 * Tools an AUTONOMOUS run (the pulse/reflect crons) may not call unless the
 * Owner has explicitly turned autopilot on.
 *
 * The pulse runs standing prompts through the SAME full Opus tool loop the
 * chat box uses (atlas.ts → chatWithTools with the whole ATLAS_TOOLS catalog).
 * When the Owner is in the chat, that is correct — they are right there. When a
 * cron runs it at 6 AM with no one watching, a standing prompt (or the model's
 * own judgment) could reach a tool that acts on their world. Only third-party
 * messaging was ever code-gated; everything here was restrained by the system
 * prompt alone. The Owner asked that automations not act without their
 * permission, so these are refused in an autonomous context and the model is
 * told to describe the action for their approval instead.
 *
 * Deliberately NOT on the list, because they are safe for an automation:
 *   - read-only tools (site_health, list/read_own_file, list_project_entries,
 *     run_diagnostics, check_inbox, consult_council, pc_status)
 *   - queue_message — third-party mail is already held in the outbox as
 *     pending (messaging.ts); a message to the Owner themselves is a notification
 *   - remember_fact / project bookkeeping — ATLAS's own memory, internal and
 *     reversible, and the whole point of the nightly reflection
 *
 * One list, exported, so the guard in atlas.ts and its test cannot drift.
 */
export const AUTONOMOUS_HELD_TOOLS: ReadonlySet<string> = new Set([
  "add_schedule_event",
  "update_schedule_event",
  "delete_schedule_event",
  "pc_run",
  "pc_files",
  "pc_browser",
  "pc_screenshot",
  "pc_kill",
  "propose_edit",
  "ship_preview",
  "upsert_scheduled_prompt",
  // Adding to the list and reading it are fine for an automation (that is how
  // the morning brief helps). Checking items off or DELETING them is the
  // Owner's call, so those are held — an automation must not quietly clear
  // their to-dos.
  "complete_todo",
  "remove_todo",
]);

/** Whether automations may take the held actions on their own. Default: NO. */
export function autopilotOn(): boolean {
  return process.env.ATLAS_AUTOPILOT === "on";
}
