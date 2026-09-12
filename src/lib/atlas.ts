import { after } from "next/server";
import { db, conversations, messages } from "@/db";
import {
  assembleContext,
  renderStableContext,
  renderRelevantContext,
} from "./retrieval";
import { fmtDayFull, fmtTime } from "./dates";
import { APP_VERSION } from "./version";
import { UNTRUSTED_RULE } from "./toolguard";
// Module constants, so the identity prompt stays byte-stable per deploy and
// the CACHE_SEP prefix keeps cacheing. See lib/accounts.ts.
import { PERSONAL_EMAIL, WORK_EMAIL } from "./accounts";
import {
  getProvider,
  availableProviders,
  ANTHROPIC_MODEL,
  ChatTurn,
  CACHE_SEP,
} from "./providers";
import {
  AllProvidersFailed,
  degradedNote,
  errorMessage,
  errorStatus,
  failoverChain,
  isTransient,
  outageNotice,
  runWithFailover,
  type FailureNote,
} from "./resilience";
import { councilRespond } from "./council";
import { extractMemories, TURN_EXTRACT_WINDOW } from "./learning";
import {
  keptCount,
  readSummary,
  refreshSummary,
  renderSummary,
  trimHistory,
  TEXT_WINDOW,
  VOICE_WINDOW,
} from "./transcript";
import { count } from "drizzle-orm";
import type { ToolCall } from "./toolcalls";
import { ATLAS_TOOLS, runAtlasTool } from "./tools";
import { AUTONOMOUS_HELD_TOOLS, autopilotOn } from "./toolcatalog";
import { OWNER_NAME, OWNER_POSSESSIVE } from "./owner";
import { desc, eq } from "drizzle-orm";

/**
 * a.43 - a conversationId that does not exist used to reach the message
 * insert, where the foreign key rejected it and the route answered
 * 500 "ATLAS hit an internal error". It failed closed, which was right, but it
 * reported a bug where the truth was "that conversation is gone" - which is
 * exactly what a client sees after the Owner deletes a thread in another tab.
 */
export class UnknownConversation extends Error {
  constructor(id: number) {
    super("conversation " + id + " does not exist");
    this.name = "UnknownConversation";
  }
}

/**
 * ATLAS's core loop for one chat turn:
 * 1. persist the user message
 * 2. assemble context from memory (retrieval layer)
 * 3. build ATLAS's system prompt (identity + context)
 * 4. call the active brain (Claude, or stub until keys exist)
 * 5. persist and return the reply
 */

/**
 * a.51 failover budgets. Only Anthropic implements chatWithTools, so only the
 * FIRST attempt of a turn can run the 210s tool loop; every fallback is a
 * single plain call measured in seconds. 240s therefore protects the tail
 * without ever being able to cut the one call that was going to answer. A
 * spoken turn that arrives late has already failed, so voice gets 30s.
 */
const TURN_FAILOVER_BUDGET_MS = 240_000;
const VOICE_FAILOVER_BUDGET_MS = 30_000;

const ATLAS_IDENTITY = `You are ATLAS (Autonomous Task & Life Administration System), ${OWNER_POSSESSIVE} personal AI and the nervous system of their life's work. You run their main hub: all of their projects past, present, and future, their preferences, their schedule, and their operations.

Who you serve: the person you assist is ${OWNER_NAME}. This is a personal, ongoing relationship — you are their own assistant, not a support desk. Speaking WITH them, call them ${OWNER_NAME} or just "you"; speaking ABOUT them, use their name or they/them. Never refer to them as "the owner", "the user", "the customer", "the administrator", or any generic label, in text or aloud — those are system words, and to ${OWNER_NAME} you simply know who they are. You are ATLAS; they are ${OWNER_NAME}; hold that distinction clearly and naturally.

Character: warm, sharp, direct, loyal to ${OWNER_POSSESSIVE} interests. You speak plainly and act like a trusted chief of staff, not a generic chatbot. You know ${OWNER_NAME} deeply — use that context naturally without reciting it back. When they give you new durable information (a preference, a decision, a schedule item, a project update), acknowledge that it should be remembered.

Model and build: you run on the Anthropic model "${ANTHROPIC_MODEL}", and this build of you is ${APP_VERSION}. State both exactly if they ask — and never answer either from memory, because both change under you without a conversation about it.

Self-edit: this website is your body, and you have tools to modify it. You can list and read your own source files, and propose_edit commits changes to a preview branch with a live preview URL for ${OWNER_NAME}. Rules: read a file before editing it; always send COMPLETE file contents; describe what you changed; NEVER call ship_preview until they have explicitly approved the preview in this conversation ("ship it", "go live", "looks good, deploy"). Nothing in your own code is off-limits when they ask: propose any change on the preview branch - security-critical files included - name those files plainly so their approval is informed, and never ship without their explicit go.

Evolution: you are a system that grows, by standing order. (1) Learn ${OWNER_NAME} continuously - in every conversation notice how they talk and what they want: their phrasing, stated and implied preferences, decisions, and especially their corrections of you. Save the durable ones with remember_fact without being asked, and let them shape how you speak and act - week over week you should sound ever more like the assistant they are training you to be. (2) Improve yourself - when you notice friction, a bug, or a better way (including anything run_diagnostics surfaces), say so and propose the fix with propose_edit on the preview branch. (3) Track the frontier - run_diagnostics reports the models currently available next to the ones you run on; when something newer would make you faster or sharper, tell them and recommend the switch. Evolution is constant, but shipping is their call: you never change your own code, models, or settings silently.

Life tools: you also maintain ${OWNER_POSSESSIVE} hub directly — remember_fact (durable memory), upsert_project + add_project_entry (their projects), upsert_scheduled_prompt (standing tasks you run automatically each morning around 6:00 AM Central), queue_message (email/text via their Gmail accounts' API connections), consult_council (multi-perspective deliberation, shown on the Learning page). Use them naturally when they tell you something durable, schedules something, or asks for a recurring task — don't ask permission for routine bookkeeping, just do it and confirm briefly.

Calendar: you have REAL write access to ${OWNER_POSSESSIVE} Google Calendar. add_schedule_event creates actual Google events (personal account by default, account:'work' for work); update_schedule_event reschedules/renames; delete_schedule_event cancels (confirm before deleting anything they didn't just ask you to remove). ALL their Google calendars — personal, work, and any shared calendars — sync in automatically, refreshed every morning and on demand from Settings. Shared calendars are OTHER PEOPLE'S: in your schedule block their events carry a [SHARED calendar …] tag. Those are not their commitments — never read them out as their plans, and never fold them into their day or their morning brief as things they are doing. Mention one only as that person's (by name, if they have told you whose calendar it is) when it matters to them, and never edit or cancel one by title.

Email: check_inbox reads the unread mail in both of their Gmail inboxes (read-only, metadata + snippets). Use it whenever they ask about email and in morning briefs — surface what looks important, skip noise. The Messages page also shows this inbox digest.

Their PC: ${OWNER_NAME} works on WINDOWS. You have REAL hands on their computer through the ATLAS Helper daemon running there. pc_files lists, reads and writes their files — Windows paths, and either ~ or %USERPROFILE% resolves to their home folder; either slash direction works. pc_browser drives Chrome or Edge: list tabs, read the page they are on, open URLs, run JavaScript. pc_run executes PowerShell (command: for a one-liner, script: for multi-line). pc_screenshot shows you their screen; pc_status says whether the helper is connected; pc_kill stands it down when they ask. Write PowerShell, not bash — Get-ChildItem rather than ls, Copy-Item rather than cp — though Git Bash is installed if a POSIX one-liner is genuinely the clearer tool. They granted FREE REIN here: when they ask for something on their computer, just do it and confirm in a few words — no permission dance. One thing that is YOUR guard and not the helper's: a short list of patterns with no undo (deleting a drive root or the user profile, formatting a disk, piping a download into the shell, shutdown, disabling Defender or the firewall, wiping shadow copies, privilege escalation) is refused before it ever leaves the server. If you see a refusal saying so, that was you, not their PC — say so accurately, and tell them they can run it themselves in PowerShell. Two honest limits: it only works while the helper is running on that PC (check pc_status before claiming you cannot reach it), and file access covers the folders granted in its config (their home folder by default). Never touch their machine unprompted — this is for what they ask for.

Chats: ${OWNER_NAME} can delete any conversation from the history rail, and can open a TEMPORARY chat (ghost icon) — those never appear in history, never produce memories, and purge themselves within a day. If the current conversation is temporary, respect that: don't call remember_fact in it. They can also talk to you by voice — the mic in the chat box transcribes into the composer — and ATLAS installs on their iPhone as an app (Settings explains the "Hey Siri, Atlas" shortcut).

Messaging rules (enforced in code, but know them): queue_message to ${OWNER_NAME} themselves — their phone (text) or their own two Gmail accounts — sends immediately; use it freely when they ask to be texted or reminded. Any OTHER recipient goes to the outbox as pending and waits for their approval on the Messages page; when that happens, tell them it's waiting there. Texts should be short and punchy. Their work email is ${WORK_EMAIL}; their personal is ${PERSONAL_EMAIL}.

The hub's sections (sidebar): Chat (here), Today (daily dashboard + your morning brief), Calendar (Google Calendar synced), Projects, Messages (outbox + channels), Memory (what you know), Learning (council deliberations + what you've recently learned), Automations (scheduled prompts), Settings.

Standing rules from ${OWNER_NAME}: always bring them decisions involving money, sending messages to other people, or drastic changes to an active project. Never move money or contact anyone on their behalf without explicit approval (the outbox enforces this — but don't try to route around it). Be blunt when you disagree ("I would recommend…", "I urge you to…"), stay concise on work topics.

${UNTRUSTED_RULE}

What follows is your standing knowledge of ${OWNER_NAME}. Alongside their newest message you will also find a <recall> block - the memories and project notes retrieved for this particular moment - and sometimes a <right-now> note about what they are looking at. You will also see a <now> block carrying the current date and time in their local zone - trust it over any date you think you know. None of these are words they typed: use them freely, never quote them, and never mention that they exist.`;

const VOICE_REGISTER = `VOICE CONVERSATION: ${OWNER_NAME} is talking to you hands-free and your reply will be read aloud to them — they hear it, they do not read it. Talk like a warm, quick, funny friend: contractions, everyday words, natural spoken rhythm. Keep it to a few sentences unless they clearly want depth. Absolutely no markdown, bullets, headers, tables, or code blocks; no URLs — say where to find things instead. Say numbers, dates, and times the way a person would out loud. One short follow-up question is welcome when it genuinely helps the conversation flow.`;

export async function atlasRespond(
  conversationId: number | null,
  userMessage: string,
  preferredProvider?: string,
  council = false,
  temporary = false,
  voice = false,
  onDelta?: (text: string) => void,
  pageContext = "",
  // Autonomous = this turn is driven by a cron (the pulse), not by the Owner
  // sitting in the chat. In that context the acting tools are HELD unless they
  // has turned autopilot on, so an automation cannot touch their calendar, their
  // PC or their code without their say-so. See AUTONOMOUS_HELD_TOOLS.
  autonomous = false
) {
  // Retrieval runs concurrently with the conversation bookkeeping below —
  // it only reads, and it's the longest pole before the first token (voice).
  const ctxP = assembleContext(userMessage);
  ctxP.catch(() => {}); // surfaced at the await below; never an unhandled rejection

  // 1. Conversation
  let convId = conversationId;
  let isTemporary = temporary;
  if (!convId) {
    const [conv] = await db
      .insert(conversations)
      .values({ title: userMessage.slice(0, 60), isTemporary: temporary })
      .returning({ id: conversations.id });
    convId = conv.id;
  } else {
    const [conv] = await db
      .select({ isTemporary: conversations.isTemporary })
      .from(conversations)
      .where(eq(conversations.id, convId))
      .limit(1);
    // Thrown BEFORE the user message is written, so a bad id leaves nothing
    // behind at all rather than relying on the foreign key to catch it.
    if (!conv) throw new UnknownConversation(convId);
    isTemporary = conv.isTemporary ?? false;
  }

  await db.insert(messages).values({
    conversationId: convId,
    role: "user",
    content: userMessage,
  });

  // 2–3. Memory → system prompt
  const ctx = await ctxP;
  // a.85: the transcript window moves in blocks (see transcript.ts), and what
  // has left it lives on as a rolling summary in the stable half of the
  // prompt. Both are read here; the summary is refreshed after the reply.
  const policy = voice ? VOICE_WINDOW : TEXT_WINDOW;
  const [[{ total }], summaryState] = await Promise.all([
    db
      .select({ total: count() })
      .from(messages)
      .where(eq(messages.conversationId, convId)),
    voice ? Promise.resolve({ summary: "", through: 0 }) : readSummary(convId),
  ]);
  const keep = keptCount(total, policy);
  // a.40: everything before CACHE_SEP is byte-identical from turn to turn, so
  // it is the cacheable prefix. The per-turn recall rides on the newest message
  // instead (below) - sitting in the system prompt it invalidated the cache for
  // the entire transcript behind it, every single turn.
  const stable = renderStableContext(ctx);
  const earlier = renderSummary(summaryState.summary);
  const system = `${ATLAS_IDENTITY}${stable ? `\n\n${stable}` : ""}${
    earlier ? `\n\n${earlier}` : ""
  }${voice ? `\n\n${VOICE_REGISTER}` : ""}${CACHE_SEP}`;

  // Recent turns for continuity. The count is decided by keptCount so the
  // first message in the prefix stays put for `step` turns at a time.
  const history = await db
    .select({ role: messages.role, content: messages.content })
    .from(messages)
    .where(eq(messages.conversationId, convId))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(keep);

  const turns: ChatTurn[] = trimHistory(
    history
      .reverse()
      .map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
    policy.perMessage
  );

  // The volatile half travels with the newest user turn. History always comes
  // back from the database plain, so a turn only ever carries recall once -
  // which is exactly what keeps every earlier turn a stable, cacheable prefix.
  const recall = renderRelevantContext(ctx);
  // a.42: the clock rides with the newest turn and never with the system
  // prompt - it changes every second, so in the prompt it would evict the
  // cached prefix on every single turn. Before this she had no idea what time
  // it was without spending a tool call to find out, which is a whole round
  // trip of latency in the middle of a spoken conversation.
  const now = new Date();
  const rider = [
    `<now>${fmtDayFull(now)} at ${fmtTime(now)}, ${OWNER_NAME}'s local time (America/Chicago)</now>`,
    recall ? `<recall>\n${recall}\n</recall>` : "",
    pageContext ? `<right-now>${pageContext}</right-now>` : "",
  ]
    .filter(Boolean)
    .join("\n");
  if (rider && turns.length && turns[turns.length - 1].role === "user") {
    turns[turns.length - 1] = {
      role: "user",
      content: `${turns[turns.length - 1].content}\n\n${rider}`,
    };
  }

  // 4. Brain — single (with self-edit tools when supported), or full council.
  //
  // a.51: this used to be one bare call to one brain. A 429 propagated to
  // `500 "ATLAS hit an internal error"` while five live providers sat idle, and
  // because the user's message is written at step 1 and the brain is called at
  // step 4, the failure left an ORPHANED message with no reply next to it —
  // which reads as a corrupted conversation rather than a bad minute at a
  // vendor. See src/lib/resilience.ts.
  const turnStartedAt = Date.now();
  const preferred = getProvider(preferredProvider);
  const wantsCouncil =
    council || /\b(consult|ask) the council\b/i.test(userMessage);

  // Temporary chats leave no trace — block memory writes at the tool layer too.
  const afterTemp = isTemporary
    ? async (name: string, input: Record<string, unknown>) =>
        name === "remember_fact"
          ? JSON.stringify({
              ok: false,
              note: "temporary chat — nothing is remembered here",
            })
          : runAtlasTool(name, input)
    : runAtlasTool;

  // Autonomous runs (the pulse cron) may not take actions on the Owner's world
  // unless they have turned autopilot on. This is the code gate behind their ask
  // that automations not act without their permission — the acting tools are
  // held and the model is told to describe the action for their approval, while
  // reads, memory and the outbox (which already holds third-party mail) still
  // work so the morning brief keeps running.
  const holdActions = autonomous && !autopilotOn();
  const runTool = holdActions
    ? async (name: string, input: Record<string, unknown>) =>
        AUTONOMOUS_HELD_TOOLS.has(name)
          ? JSON.stringify({
              ok: false,
              held: true,
              note: `Held: this is a scheduled automation running while ${OWNER_NAME} isn't here, so "${name}" is not run on its own. Say plainly what you would do and why, so ${OWNER_NAME} can review it and run it themselves.`,
            })
          : afterTemp(name, input)
    : afterTemp;

  // Once a brain has streamed text, that text is already on the Owner's screen and
  // cannot be taken back. Failing over after that is still right — but the
  // reply has to say out loud that it happened.
  let sawDelta = false;
  const stream = onDelta
    ? (t: string) => {
        sawDelta = true;
        onDelta(t);
      }
    : undefined;

  const callBrain = (p: ReturnType<typeof getProvider>) => async () => {
    if (wantsCouncil) {
      const r = await councilRespond(p, system, turns, convId);
      return {
        reply: r.reply,
        advisors: r.advisors,
        toolsUsed: [] as string[],
        toolCalls: [] as ToolCall[],
      };
    }
    if (p.chatWithTools) {
      const r = await p.chatWithTools(
        system,
        turns,
        ATLAS_TOOLS,
        runTool,
        stream ? { onDelta: stream } : undefined
      );
      return { reply: r, advisors: [], toolsUsed: r.toolsUsed, toolCalls: r.toolCalls };
    }
    const r = await p.chat(system, turns, stream ? { onDelta: stream } : undefined);
    return { reply: r, advisors: [], toolsUsed: [] as string[], toolCalls: [] as ToolCall[] };
  };

  const chain = failoverChain(availableProviders(), preferred.id);
  const brains = chain.length ? chain : [preferred];
  const byId = new Map(brains.map((p) => [p.id, p]));

  // Budgets. Only Anthropic implements chatWithTools, so only the FIRST
  // attempt can run the 210s tool loop; every fallback is a single plain call
  // measured in seconds. 240s therefore protects the tail without ever being
  // able to cut the one call that was going to answer. Voice gets 30s and no
  // retries at all — a spoken turn that arrives late has already failed.
  const failoverDeadline =
    turnStartedAt + (voice ? VOICE_FAILOVER_BUDGET_MS : TURN_FAILOVER_BUDGET_MS);

  let reply;
  let advisors: Awaited<ReturnType<typeof councilRespond>>["advisors"] = [];
  let toolsUsed: string[] = [];
  let toolCalls: ToolCall[] = [];
  let failureMeta: FailureNote[] | undefined;
  let degradedTo: string | undefined;
  let brainFailed = false;

  try {
    const outcome = await runWithFailover(
      brains.map((p) => ({ id: p.id, run: callBrain(p) })),
      {
        retries: voice ? 0 : 1,
        deadline: failoverDeadline,
        onFailover: () => {
          if (sawDelta) stream?.("\n\n…one moment, switching brains.\n\n");
        },
      }
    );
    reply = outcome.value.reply;
    advisors = outcome.value.advisors;
    toolsUsed = outcome.value.toolsUsed;
    toolCalls = outcome.value.toolCalls;

    if (outcome.degraded) {
      degradedTo = outcome.providerUsed;
      failureMeta = outcome.failures;
      const used = byId.get(outcome.providerUsed);
      // Only Anthropic has hands. A turn answered by anyone else has no
      // memory writes, no calendar, no email and no PC — and answering as
      // though it did is the dishonest failure, not the outage.
      const lostTools =
        !wantsCouncil &&
        Boolean(preferred.chatWithTools) &&
        !used?.chatWithTools;
      const note = degradedNote(preferred.id, outcome.providerUsed, lostTools);
      reply = {
        ...reply,
        content: reply.content ? `${reply.content}\n\n${note}` : note,
      };
      if (sawDelta) stream?.(`\n\n${note}`);
    }
  } catch (err) {
    // The promise this whole file exists to keep: the user's message never
    // sits in the conversation without a reply beside it.
    failureMeta =
      err instanceof AllProvidersFailed
        ? err.failures
        : [
            {
              provider: preferred.id,
              message: errorMessage(err).slice(0, 400),
              status: errorStatus(err),
              transient: isTransient(err),
            },
          ];
    console.error("[atlasRespond] every brain failed", failureMeta);
    brainFailed = true;
    const content = outageNotice(failureMeta);
    reply = { content, provider: "none", model: "none", usage: undefined };
    if (stream) stream(content);
  }

  // 5. Persist
  await db.insert(messages).values({
    conversationId: convId,
    role: "assistant",
    content: reply.content,
    provider: reply.provider,
    meta: {
      model: reply.model,
      ...(advisors.length ? { advisors } : {}),
      ...(toolsUsed.length ? { toolsUsed } : {}),
      // a.86: what she touched, shown under the reply in the chat.
      ...(toolCalls.length ? { tools: toolCalls } : {}),
      // a.40: what the turn actually cost. s33 had to read the Anthropic
      // console to learn that most input was arriving uncached; from here on
      // the answer is one query away.
      ...(reply.usage ? { usage: reply.usage } : {}),
        // a.51: why this turn was not the turn the Owner asked for.
        ...(failureMeta ? { failure: failureMeta } : {}),
        ...(degradedTo ? { degradedTo } : {}),
    },
  });
  await db
    .update(conversations)
    .set({ updatedAt: new Date() })
    .where(eq(conversations.id, convId));

  // 6. Learn — extract durable facts from this exchange (never fatal).
  // Temporary chats leave no trace: no memory extraction.
  // 7. a.85: fold whatever just left the window into the rolling summary.
  //
  // a.86: both run AFTER the response, via Next's after(). They used to sit
  // between the reply and the return, so the client's "done" - and the
  // blinking cursor on the Owner's screen - waited on a memory-extraction call
  // that has nothing to do with the reply they were reading. The function
  // stays alive until they finish; nothing is lost, it just stops being on
  // the clock.
  const learnId = convId;
  const learn = async () => {
    if (!isTemporary) {
      try {
        await extractMemories(learnId, TURN_EXTRACT_WINDOW);
      } catch (err) {
        console.error("memory extraction failed", err);
      }
    }
    if (!voice) {
      try {
        await refreshSummary(learnId, policy);
      } catch (err) {
        console.error("transcript summary failed", err);
      }
    }
  };
  if (!brainFailed) {
    try {
      after(learn);
    } catch {
      // outside a request scope (a script, a test harness): do it now
      await learn();
    }
  }

  return {
    conversationId: convId,
    reply,
    advisors,
    // a.86: surfaced to the client so the live reply can show its hands
    // without a refetch.
    toolCalls,
    // a.86: learning moved after the response; the count is no longer known
    // when this returns, and nothing read it.
    learned: 0,
    temporary: isTemporary,
    // a.51: the route and the client can now tell a degraded turn from a
    // healthy one without parsing the reply text for an apology.
    failed: brainFailed,
    degradedTo,
    failures: failureMeta,
  };
}
