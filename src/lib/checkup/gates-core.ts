import { db } from "@/db";
import { sql } from "drizzle-orm";
import { getProvider, providerStatus } from "@/lib/providers";
import { readFile } from "@/lib/github";
import { elMinutes } from "@/lib/voicecost";
import { describeMemoryWindow } from "@/lib/metrics";
import { withBudget, BudgetExceeded, errorMessage } from "@/lib/resilience";
import { type Ctx, PROVIDER_BUDGET_MS, probe } from "./shared";

/**
 * a.82 - gates 8-12: the inside of the machine. Database shape, memory
 * hygiene, the six brains, the voice chain and Google. Moved unchanged from
 * checkup/route.ts.
 */

// 8. Database
export async function stepDb(c: Ctx): Promise<void> {
  const rows = (await db.execute(sql`
    SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
  `)) as unknown as Array<{ table_name: string }>;
  const tables = Array.from(rows).map((r) => r.table_name).sort();
  c.metrics.tables = tables;
  const expected = ["memories", "projects", "preferences", "schedule_events", "scheduled_prompts", "conversations", "messages"];
  for (const t of expected)
    if (!tables.includes(t))
      c.findings.push({
        severity: "critical",
        text: "A core table is missing.",
        evidence: "expected table " + t,
        fix: "Run the migrations in drizzle/ against the Neon database.",
      });
  const counts: Record<string, number> = {};
  for (const t of tables.slice(0, 25)) {
    try {
      const r = (await db.execute(sql.raw('SELECT count(*)::int AS n FROM "' + t + '"'))) as unknown as Array<{ n: number }>;
      counts[t] = Array.from(r)[0]?.n ?? 0;
    } catch {
      counts[t] = -1;
    }
  }
  c.metrics.rowCounts = counts;
  if (tables.includes("messages") && tables.includes("conversations")) {
    const orph = (await db.execute(sql`
      SELECT count(*)::int AS n FROM messages m
      LEFT JOIN conversations c ON c.id = m.conversation_id
      WHERE c.id IS NULL
    `)) as unknown as Array<{ n: number }>;
    const n = Array.from(orph)[0]?.n ?? 0;
    c.metrics.orphanMessages = n;
    if (n > 0)
      c.findings.push({
        severity: "medium",
        text: "Messages exist with no parent conversation.",
        evidence: n + " orphaned rows",
        fix: "Add the foreign key with ON DELETE CASCADE, then delete the strays.",
      });
  }
}

// 9. Memory hygiene
export async function stepMemory(c: Ctx): Promise<void> {
    // a.59: `memories` counted every row including deactivated ones, while
    // duplicateClusters below counts only active = true. Two numbers in one
    // report that quietly measure different populations.
    const total = (await db.execute(sql`
      SELECT count(*)::int AS n, count(*) FILTER (WHERE active = true)::int AS active
      FROM memories
    `)) as unknown as Array<{ n: number; active: number }>;
    const totals = Array.from(total)[0];
    c.metrics.memories = totals?.n ?? 0;
    c.metrics.memoriesActive = totals?.active ?? 0;
  const dupes = (await db.execute(sql`
    SELECT left(lower(content), 60) AS head, count(*)::int AS n
    FROM memories WHERE active = true
    GROUP BY 1 HAVING count(*) > 1 ORDER BY 2 DESC LIMIT 60
  `)) as unknown as Array<{ head: string; n: number }>;
  const list = Array.from(dupes);
  // a.31 - the old LIMIT was 15 and the gate reported list.length, so this
  // number was the cap rather than the count and read as exactly 15 every
  // time. It now counts up to 60 and shows the worst 15.
  c.metrics.duplicateClusters = list.length;
  c.metrics.duplicates = list.slice(0, 15).map((d) => d.n + "x " + d.head);
  if (list.length > 3)
    c.findings.push({
      severity: "low",
      text: "Memory is over-saving near-duplicates.",
      evidence: list.length + " clusters share an opening line, the largest with " + (list[0]?.n ?? 0) + " copies",
      fix: "Tighten the extraction prompt (PATCH /api/prompts, id 4) so a restatement is not a new memory.",
    });
    // a.59 (E6): the count was right and unreadable - every memory ATLAS has
    // is younger than the window, so "new this week" WAS the total. The
    // query keeps its meaning; the report now says which of the two the
    // number currently is, and stops saying it the day that stops being
    // true. See src/lib/metrics.ts.
    const WINDOW_DAYS = 7;
    const win = Array.from(
      (await db.execute(sql`
      SELECT
        count(*) FILTER (WHERE created_at > now() - make_interval(days => 7))::int AS n,
        count(*)::int AS total,
        COALESCE(EXTRACT(DAY FROM now() - min(created_at))::int, 0) AS oldest_days
      FROM memories
    `)) as unknown as Array<{ n: number; total: number; oldest_days: number }>
    )[0];
    c.metrics.newThisWeek = win?.n ?? 0;
    c.metrics.memoryOldestDays = win?.oldest_days ?? 0;
    const note = describeMemoryWindow({
      newInWindow: win?.n ?? 0,
      total: win?.total ?? 0,
      oldestDays: win?.oldest_days ?? 0,
      windowDays: WINDOW_DAYS,
    });
    if (note) c.metrics.newThisWeekNote = note;
  // a.30 assertions - the voice-transcript contract, checked against the
  // data rather than against the code that wrote it.
  const voice = Array.from(
    (await db.execute(sql`
      SELECT
        count(*)::int AS rows,
        count(*) FILTER (WHERE engine IS NULL)::int AS no_engine,
        count(*) FILTER (WHERE engine = 'el' AND external_id IS NULL)::int
          AS el_no_external,
        count(*) FILTER (WHERE external_id IS NOT NULL)::int AS with_external,
        count(DISTINCT external_id)::int AS distinct_external
      FROM conversations WHERE kind = 'voice'
    `)) as unknown as Array<Record<string, number>>
  );
  const v = voice[0];
  c.metrics.voiceConversations = v?.rows ?? 0;
  if (v && v.no_engine > 0)
    c.findings.push({
      severity: "low",
      text: "Voice conversations stored without an engine.",
      evidence: v.no_engine + " rows are kind=voice with engine null",
      fix: "op:turn always writes engine - a null means something else created the row.",
    });
  if (v && v.el_no_external > 0)
    c.findings.push({
      severity: "low",
      text: "ElevenLabs calls stored without their conversation id.",
      evidence: v.el_no_external + " el rows have no external_id",
      fix: "external_id arrives in conversation_initiation_metadata. Without it the call cannot be traced back to its audio, timings or termination reason.",
    });
  if (v && v.with_external !== v.distinct_external)
    c.findings.push({
      severity: "medium",
      text: "The same call is filed twice.",
      evidence:
        v.with_external - v.distinct_external +
        " duplicate external_id values among voice conversations",
      fix: "op:turn once:true matches on external_id to stop this. A duplicate means a live capture and a backfill each created a row.",
    });
  // Voice conversations inside the evolve pass window. This was named
  // heldOutOfEvolve when LEARN_FROM_VOICE was false; it was flipped to true
  // the same day, so the number now counts what the pass WILL read rather
  // than what it refuses. Renaming rather than leaving a comment that
  // quietly means the opposite of what it says.
  const inScope = Array.from(
    (await db.execute(sql`
      SELECT count(*)::int AS n FROM conversations
      WHERE is_temporary = false AND kind <> 'text'
        AND updated_at > now() - interval '24 hours'
    `)) as unknown as Array<{ n: number }>
  );
  c.metrics.voiceInEvolveScope = inScope[0]?.n ?? 0;
}

// 10. AI providers
export async function stepProviders(c: Ctx): Promise<void> {
  const status = providerStatus();
  const out: Record<string, unknown> = {};
  for (const p of status)
    if (p.id === "stub" || !p.available) out[p.id] = p.available ? "available" : "no key";
  const live = status.filter((p) => p.id !== "stub" && p.available);

  // a.63 (E11): this used to await six live model calls one after another,
  // with no clock on any of them. Any single hung provider spent the whole
  // function budget, Vercel killed the invocation, and the step returned
  // NOTHING - including the answers from the five brains that did reply. A
  // check that cannot finish its own step is a check reporting on 14 of 15.
  //
  // Now: all of them at once, each on its own budget. The step costs the
  // slowest single provider rather than the sum, and a provider that never
  // answers becomes a finding instead of an outage.
  const settled = await Promise.all(
    live.map(async (p) => {
      const t0 = Date.now();
      try {
        const reply = await withBudget(
          getProvider(p.id).chat("Reply with the single word: ok", [{ role: "user", content: "ping" }], { maxTokens: 8 }),
          PROVIDER_BUDGET_MS,
          p.id
        );
        return { id: p.id, ms: Date.now() - t0, reply, err: null as unknown };
      } catch (err) {
        return { id: p.id, ms: Date.now() - t0, reply: null, err };
      }
    })
  );

  // Findings are pushed in provider order, not completion order, so two runs
  // of the same check read the same way round.
  for (const r of settled) {
    if (r.err) {
      const timedOut = r.err instanceof BudgetExceeded;
      const msg = timedOut ? "no answer within " + PROVIDER_BUDGET_MS + "ms" : errorMessage(r.err).slice(0, 140);
      out[r.id] = { ms: r.ms, [timedOut ? "timedOut" : "error"]: msg };
      c.findings.push({
        severity: r.id === "anthropic" ? "high" : "low",
        text: timedOut
          ? "A configured brain did not answer inside its budget."
          : "A configured brain has a key but does not answer.",
        evidence: r.id + ": " + msg,
        fix:
          r.id === "anthropic"
            ? "This is ATLAS's primary brain - check the key, the account balance and the provider status page now."
            : "Fix the account or remove the key; a dead provider inflates the council roster.",
      });
      continue;
    }
    const said = (r.reply?.content ?? "").trim();
    out[r.id] = { ms: r.ms, model: r.reply?.model, said: said.slice(0, 20) };
    if (!said)
      // a.30 - a brain that returns 200 with nothing in it used to walk
      // straight through this gate, because the gate only asked whether the
      // call came back. An empty seat is a silent weakening: she looks like
      // she consulted six brains and consulted five.
      c.findings.push({
        severity: "medium",
        text: "A configured brain answers, but with nothing in it.",
        evidence: r.id + ": 200 in " + r.ms + "ms, said nothing",
        fix: "Check the output budget - a thinking model spends the whole token cap on reasoning and returns no parts at all. Raise maxOutputTokens or turn thinking off for short calls.",
      });
  }
  c.metrics.providers = out;
  c.metrics.providersSlowestMs = settled.reduce((m, r) => Math.max(m, r.ms), 0);
}

// 11. Voice chain
export async function stepVoice(c: Ctx): Promise<void> {
  const key = process.env.ELEVENLABS_API_KEY;
  const agentId = process.env.ELEVENLABS_AGENT_ID;
  if (!key || !agentId) {
    c.findings.push({
      severity: "medium",
      text: "The ElevenLabs track is not configured on this deployment.",
      evidence: "ELEVENLABS_API_KEY or ELEVENLABS_AGENT_ID is absent",
      fix: "Add both in Vercel, or accept that voice is built-in only.",
    });
    return;
  }
  const H = { "xi-api-key": key };
  const agent = (await fetch("https://api.elevenlabs.io/v1/convai/agents/" + agentId, { headers: H, cache: "no-store" }).then((r) => (r.ok ? r.json() : null))) as {
    conversation_config?: {
      tts?: Record<string, unknown>;
      asr?: Record<string, unknown>;
      conversation?: { client_events?: string[]; text_only?: boolean; max_duration_seconds?: number };
      turn?: Record<string, unknown>;
    };
  } | null;
  if (!agent) {
    c.findings.push({
      severity: "high",
      text: "The ElevenLabs agent could not be read.",
      evidence: "GET /v1/convai/agents/" + agentId + " failed",
      fix: "Check the key and the agent id.",
    });
    return;
  }
  const tts = agent.conversation_config?.tts ?? {};
  const conv = agent.conversation_config?.conversation ?? {};
  const asr = agent.conversation_config?.asr ?? {};
  const turn = agent.conversation_config?.turn ?? {};
  c.metrics.model = tts.model_id;
  c.metrics.outputFormat = tts.agent_output_audio_format;
  c.metrics.inputFormat = asr.user_input_audio_format;
  c.metrics.expressive = tts.expressive_mode;
  c.metrics.clientEvents = conv.client_events;
  c.metrics.maxDuration = conv.max_duration_seconds;
  c.metrics.turnTimeout = turn.turn_timeout;

  const file = (await readFile("src/lib/agents.ts", "main")) as { content?: string } | null;
  const m = (file?.content ?? "").match(/EL_OUT_RATE\s*=\s*(\d+)/);
  const clientRate = m ? Number(m[1]) : 0;
  const agentRate = Number(String(tts.agent_output_audio_format ?? "").replace(/[^0-9]/g, ""));
  c.metrics.clientRate = clientRate;
  if (clientRate && agentRate && clientRate !== agentRate)
    c.findings.push({
      severity: "critical",
      text: "The audio format contract is broken between the agent and the client.",
      evidence: "agent " + agentRate + " Hz vs EL_OUT_RATE " + clientRate,
      fix: "These two must always move together. Set EL_OUT_RATE in src/lib/agents.ts to " + agentRate + ".",
    });

  const events = conv.client_events ?? [];
  if (!events.includes("ping"))
    c.findings.push({
      severity: "high",
      text: "The agent never sends ping, so a live call has no keepalive.",
      evidence: "client_events = " + events.join(", "),
      fix: "Apply the agent configuration from Settings; a.22 writes the full event set.",
    });
  if (!events.includes("conversation_initiation_metadata"))
    c.findings.push({
      severity: "medium",
      text: "The handshake event is off, so the client cannot verify the audio format at runtime.",
      evidence: "client_events = " + events.join(", "),
      fix: "Apply the agent configuration from Settings.",
    });
  if (!events.includes("vad_score"))
    c.findings.push({
      severity: "high",
      text:
        "The ASR heartbeat is off, so the client cannot tell a long sentence from a dead line.",
      evidence: "client_events = " + events.join(", "),
      fix: "Apply the agent configuration from Settings; a.27 adds vad_score and tentative_user_transcript.",
    });
  if (conv.text_only === true)
    c.findings.push({
      severity: "critical",
      text: "The agent is in text-only mode and will never speak.",
      evidence: "conversation.text_only = true",
      fix: "Apply the agent configuration from Settings; it sets text_only false.",
    });

  if (c.allowFix && (!events.includes("ping") ||
      !events.includes("conversation_initiation_metadata") ||
      !events.includes("vad_score") ||
      conv.text_only === true)) {
    const r = await fetch(c.origin + "/api/agents/setup", {
      method: "POST",
      headers: { cookie: c.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        op: "apply",
        model: String(tts.model_id ?? "eleven_v3_conversational"),
        format: String(tts.agent_output_audio_format ?? "pcm_24000"),
      }),
    });
    if (r.ok) c.repaired.push("Re-applied the agent configuration so the full client-event set is on.");
  }

  const sub = (await fetch("https://api.elevenlabs.io/v1/user/subscription", { headers: H, cache: "no-store" }).then((r) => (r.ok ? r.json() : null))) as Record<string, unknown> | null;
  if (sub) {
    const used = Number(sub.character_count ?? 0);
    const limit = Number(sub.character_limit ?? 0);
    c.metrics.creditsLeft = Math.max(0, limit - used);
    c.metrics.minutesLeft = elMinutes(Math.max(0, limit - used));
    c.metrics.tier = sub.tier;
    if (limit > 0 && used > limit * 0.9)
      c.findings.push({
        severity: "medium",
        text: "The ElevenLabs month is nearly spent.",
        evidence: used + " of " + limit + " credits used",
        fix: "Budget the remaining minutes, or move to the built-in voice until the reset.",
      });
  }

  try {
    const sessions = (await db.execute(sql`
      SELECT engine, count(*)::int AS sessions, coalesce(sum(turns),0)::int AS turns
      FROM voice_sessions WHERE ended_at > now() - interval '30 days' GROUP BY engine
    `)) as unknown as Array<Record<string, unknown>>;
    c.metrics.voiceSessions = Array.from(sessions);
  } catch {
    c.metrics.voiceSessions = [];
  }
}

// 12. Google
export async function stepGoogle(c: Ctx): Promise<void> {
  const res = await probe(c.origin + "/api/google/accounts", { headers: { cookie: c.cookie } }, 8000);
  if (res.status !== 200) {
    c.findings.push({
      severity: "medium",
      text: "The Google accounts endpoint did not answer.",
      evidence: "status " + res.status,
      fix: "Open Settings and reconnect the affected account.",
    });
    return;
  }
  const data = JSON.parse(res.body || "{}") as {
    accounts?: { email: string; status: string; lastSyncedAt: string | null; lastEventCount: number }[];
  };
  const accounts = data.accounts ?? [];
  c.metrics.accounts = accounts.map((a) => a.email + " " + a.status + " " + (a.lastEventCount ?? 0) + " events");
  if (!accounts.length)
    c.findings.push({
      severity: "medium",
      text: "No Google account is connected.",
      evidence: "0 accounts",
      fix: "Settings, Google accounts, Connect.",
    });
  for (const a of accounts) {
    if (a.status !== "connected")
      c.findings.push({
        severity: "high",
        text: "A Google account needs re-authorisation.",
        evidence: a.email + " is " + a.status,
        fix: "Settings, Google accounts, reconnect.",
      });
    const age = a.lastSyncedAt ? Date.now() - new Date(a.lastSyncedAt).getTime() : Infinity;
    if (age > 36 * 3600 * 1000)
      c.findings.push({
        severity: "medium",
        text: "A calendar has not synced in over a day and a half.",
        evidence: a.email + " last synced " + (a.lastSyncedAt ?? "never"),
        fix: "Press Sync now; if it stays stale, the refresh token is the suspect.",
      });
  }
}

