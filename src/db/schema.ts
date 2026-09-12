import {
  pgTable,
  serial,
  text,
  timestamp,
  boolean,
  integer,
  bigint,
  numeric,
  date,
  jsonb,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// ── Projects: Acme, Orion, and everything future ─────────────────
export const projects = pgTable("projects", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  status: text("status").notNull().default("active"), // active | paused | completed | archived
  summary: text("summary").notNull().default(""),
  details: text("details").notNull().default(""), // longer-form context ATLAS can draw on
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ── Project entries: notes, updates, decisions per project ──────────
export const projectEntries = pgTable(
  "project_entries",
  {
    id: serial("id").primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("note"), // note | decision | update | task
    content: text("content").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("entries_project_idx").on(t.projectId)]
);

// ── Preferences: how the Owner likes things done ──────────────────────────
export const preferences = pgTable("preferences", {
  id: serial("id").primaryKey(),
  category: text("category").notNull().default("general"), // general | communication | work | tools | schedule
  key: text("key").notNull().unique(),
  value: text("value").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ── Schedule: events ATLAS knows about ────────────────────────────────
export const scheduleEvents = pgTable(
  "schedule_events",
  {
    id: serial("id").primaryKey(),
    title: text("title").notNull(),
    startsAt: timestamp("starts_at").notNull(),
    endsAt: timestamp("ends_at"),
    notes: text("notes").notNull().default(""),
    recurrence: text("recurrence"), // null | daily | weekly | monthly (expanded later)
    calendar: text("calendar").notNull().default(""), // which calendar it came from ("" = added by hand/ATLAS)
    externalId: text("external_id"), // Google Calendar event id — dedupe key for API sync
    calendarId: text("calendar_id"), // Google calendarList id — write-side target for edits/cancels
    // a.113: Google's accessRole for the calendar this came from - "owner" for
    // the Owner's own, "writer"/"reader"/"freeBusyReader" for one shared WITH
    // them. Null = synced before this existed, or added by hand; read as theirs.
    accessRole: text("access_role"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("events_starts_idx").on(t.startsAt),
    index("events_external_idx").on(t.externalId),
  ]
);

// ── Scheduled prompts: things ATLAS should do/ask on a schedule ───────
export const scheduledPrompts = pgTable("scheduled_prompts", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  prompt: text("prompt").notNull(),
  cadence: text("cadence").notNull(), // human-readable for v1; executed in phase 3
  enabled: boolean("enabled").notNull().default(true),
  lastRunAt: timestamp("last_run_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ── Conversations & messages: every exchange with ATLAS ───────────────
export const conversations = pgTable("conversations", {
  id: serial("id").primaryKey(),
  title: text("title").notNull().default("New conversation"),
  // Temporary chats: hidden from history, skipped by memory extraction,
  // purged automatically by the pulse after ~24h.
  isTemporary: boolean("is_temporary").notNull().default(false),
  // a.30 - voice calls land in these same tables rather than a parallel
  // store: /conversations renders them with no new UI, retrieval picks
  // them up for free, and the evolve pass is one filter away from reading
  // them. kind separates them from typed chat, engine records which stack
  // produced them, and externalId points at ElevenLabs' own record of the
  // call - which holds the audio, the per-turn timings and the termination
  // reason. Keep the pointer; do not duplicate the data.
  kind: text("kind").notNull().default("text"), // 'text' | 'voice'
  engine: text("engine"), // 'el' | 'rt' - null for typed chat
  externalId: text("external_id"), // ElevenLabs conv_... cross-reference
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const messages = pgTable(
  "messages",
  {
    id: serial("id").primaryKey(),
    conversationId: integer("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: text("role").notNull(), // user | assistant
    content: text("content").notNull(),
    provider: text("provider"), // which brain answered: anthropic | openai | xai | stub
    meta: jsonb("meta"), // token counts, model, retrieval trace, etc.
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("messages_conversation_idx").on(t.conversationId)]
);

// ── Channels: where ATLAS can reach people (Phase 5) ──────────────────
export const channels = pgTable("channels", {
  id: serial("id").primaryKey(),
  kind: text("kind").notNull(), // email | sms
  label: text("label").notNull(),
  address: text("address").notNull().unique(), // email addr or sms gateway addr
  transport: text("transport").notNull(), // gmail-personal | gmail-work | sms-gateway
  isSelf: boolean("is_self").notNull().default(true), // belongs to the Owner themselves
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ── Outbox: every outbound message, approval-gated ──────────────────
export const outbox = pgTable(
  "outbox",
  {
    id: serial("id").primaryKey(),
    channelId: integer("channel_id").references(() => channels.id, {
      onDelete: "set null",
    }),
    toAddress: text("to_address").notNull(),
    subject: text("subject").notNull().default(""),
    body: text("body").notNull(),
    // pending (needs the Owner) | approved | sent | failed | canceled
    status: text("status").notNull().default("pending"),
    error: text("error"),
    source: text("source").notNull().default("atlas"), // atlas | owner | pulse
    approvedAt: timestamp("approved_at"),
    sentAt: timestamp("sent_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("outbox_status_idx").on(t.status)]
);

// ── Google accounts: OAuth connections (calendar + gmail) ───────────
export const googleAccounts = pgTable("google_accounts", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  label: text("label").notNull().default(""), // personal | work | ...
  refreshToken: text("refresh_token").notNull(),
  scopes: text("scopes").notNull().default(""),
  status: text("status").notNull().default("connected"), // connected | error
  lastSyncedAt: timestamp("last_synced_at"),
  lastEventCount: integer("last_event_count").notNull().default(0),
  connectedAt: timestamp("connected_at").notNull().defaultNow(),
});

// ── Calendar sources: ICS feeds ATLAS re-syncs on her pulse ───────────
export const calendarSources = pgTable("calendar_sources", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  url: text("url").notNull().unique(),
  enabled: boolean("enabled").notNull().default(true),
  lastSyncedAt: timestamp("last_synced_at"),
  lastCount: integer("last_count").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ── Council: multi-AI deliberations, visible on /learning ───────────
export const councilSessions = pgTable("council_sessions", {
  id: serial("id").primaryKey(),
  question: text("question").notNull(),
  mode: text("mode").notNull().default("solo"), // solo | council
  conversationId: integer("conversation_id").references(() => conversations.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const councilTurns = pgTable(
  "council_turns",
  {
    id: serial("id").primaryKey(),
    sessionId: integer("session_id")
      .notNull()
      .references(() => councilSessions.id, { onDelete: "cascade" }),
    speaker: text("speaker").notNull(), // analyst | skeptic | visionary | openai | xai | atlas
    model: text("model").notNull().default(""),
    role: text("role").notNull().default("advisor"), // advisor | synthesis
    content: text("content").notNull(),
    ok: boolean("ok").notNull().default(true),
    /**
     * How long this turn's model call took, in milliseconds.
     *
     * Added at the rebuild, and the reason is that the council's whole value
     * is being able to see HOW the answer was reached — and a seat that took
     * 7.7 seconds and a seat that took 700ms were, in the record, identical.
     * The measured latencies that drove this app's timeout budgets (mistral
     * at 7.7s, which a 7s budget then misread as a dead provider) existed
     * only in code comments. Now they are data.
     *
     * Nullable on purpose: every session recorded before this column existed
     * genuinely has no timing, and writing 0 would claim those seats were
     * instant. Absent and zero are different facts.
     */
    ms: integer("ms"),
    /**
     * Which round the turn belongs to. 1 = independent positions, 2+ =
     * chaired discussion. Null for turns outside the round structure
     * (synthesis, the Devil's Advocate, the rebuttal).
     *
     * Also nullable for the same reason: older rows encode the round in a
     * "[round N] " text prefix, which is a parse, not a fact. The reader
     * prefers this column and falls back to the prefix.
     */
    round: integer("round"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("council_turns_session_idx").on(t.sessionId)]
);

// ── Memories: discrete facts ATLAS knows ──────────────────────────────
export const memories = pgTable(
  "memories",
  {
    id: serial("id").primaryKey(),
    content: text("content").notNull(),
    category: text("category").notNull().default("general"), // general | person | project | preference | schedule | operation
    source: text("source").notNull().default("manual"), // manual | conversation | import
    sourceRef: text("source_ref"), // e.g. conversation id it was learned from
    importance: integer("importance").notNull().default(3), // 1–5, weighs retrieval
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("memories_category_idx").on(t.category)]
);

// ────────────────────────────────────────────────────────────────────
// Finances
//
// MONEY IS AN INTEGER NUMBER OF CENTS, EVERYWHERE. Not numeric, not real,
// not a string. Postgres numeric is exact but arrives as a string and every
// call site then decides for itself whether to parseFloat it, which is how
// a rounding rule ends up being made in four places by three people. Cents
// in a bigint is exact, sums with +, and cannot be accidentally averaged
// into a fraction of a penny. The only place a decimal point exists is the
// formatter, and the formatter is pure and tested.
//
// SIGN IS A FACT ABOUT THE ROW, NOT ABOUT THE VIEW. amountCents is negative
// for money leaving and positive for money arriving, on every account kind
// including credit cards. A schema that stores spending as a positive
// number and flips it at render time gets the flip wrong exactly once - on
// a refund - and the total silently drifts.
//
// Balances are a HISTORY, not a column on the account. A single
// "current balance" field cannot draw a chart, cannot answer "what changed
// since Tuesday", and is the field that goes stale without anything
// noticing. One row per account per as-of date, unique on the pair.
//
// Every column here is synthetic-data-safe by design: there is no field for
// an account number, a routing number, an access token or an institution
// credential, so there is nowhere for one to be stored by accident. Linking
// a real institution is a separate decision with a separate schema, and
// the Owner makes it.
// ────────────────────────────────────────────────────────────────────

export const financeAccounts = pgTable(
  "finance_accounts",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    institution: text("institution").notNull().default(""),
    // checking | savings | credit | brokerage | retirement | loan
    // Whether a kind is an asset or a liability is decided in lib/finances.ts,
    // not stored, so the two can never disagree.
    kind: text("kind").notNull(),
    currency: text("currency").notNull().default("USD"),
    // A closed account keeps its history and leaves the net-worth roll-up.
    closedAt: timestamp("closed_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("finance_accounts_kind_idx").on(t.kind),
    /*
     * The natural key, and the thing that makes the seed's
     * onConflictDoNothing actually DO nothing on a re-run.
     *
     * 0005 shipped with only the serial primary key. A serial can never
     * conflict, so every insert was a fresh row with a new id — and since
     * every child table's unique index is scoped by account_id, none of
     * theirs fired either. Seeding twice doubled every number on the page,
     * net worth included.
     */
    uniqueIndex("finance_accounts_name_idx").on(t.name, t.institution),
  ]
);

export const accountBalances = pgTable(
  "account_balances",
  {
    id: serial("id").primaryKey(),
    accountId: integer("account_id")
      .notNull()
      .references(() => financeAccounts.id, { onDelete: "cascade" }),
    // A calendar date, stored as a date: an as-of balance has no clock time,
    // and giving it one means a timezone converts it across a day boundary.
    asOf: date("as_of").notNull(),
    balanceCents: bigint("balance_cents", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    // One balance per account per day. Without this a re-run of an importer
    // doubles the history and the chart grows a step nobody can explain.
    uniqueIndex("account_balances_account_date_idx").on(t.accountId, t.asOf),
    index("account_balances_as_of_idx").on(t.asOf),
  ]
);

export const financeTransactions = pgTable(
  "finance_transactions",
  {
    id: serial("id").primaryKey(),
    accountId: integer("account_id")
      .notNull()
      .references(() => financeAccounts.id, { onDelete: "cascade" }),
    postedAt: date("posted_at").notNull(),
    description: text("description").notNull(),
    merchant: text("merchant").notNull().default(""),
    // One of CATEGORIES in lib/finances.ts. Kept as text rather than an enum
    // so adding a category is a code change and not a migration.
    category: text("category").notNull().default("other"),
    // Negative = money out. See the header.
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    // A pending transaction can still change amount or vanish entirely, so
    // it is excluded from any total that is presented as settled.
    pending: boolean("pending").notNull().default(false),
    reviewed: boolean("reviewed").notNull().default(false),
    // Dedupe key for a future importer. Nothing writes it today.
    externalId: text("external_id"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("finance_tx_account_idx").on(t.accountId),
    index("finance_tx_posted_idx").on(t.postedAt),
    index("finance_tx_category_idx").on(t.category),
    uniqueIndex("finance_tx_external_idx").on(t.externalId),
  ]
);

export const holdings = pgTable(
  "finance_holdings",
  {
    id: serial("id").primaryKey(),
    accountId: integer("account_id")
      .notNull()
      .references(() => financeAccounts.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    name: text("name").notNull().default(""),
    // Fractional shares are real, and eight places is what brokerages quote.
    // This arrives as a string and is parsed once, in lib/finances.ts.
    quantity: numeric("quantity", { precision: 20, scale: 8 }).notNull(),
    costBasisCents: bigint("cost_basis_cents", { mode: "number" }).notNull(),
    marketValueCents: bigint("market_value_cents", { mode: "number" }).notNull(),
    asOf: date("as_of").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("finance_holdings_account_idx").on(t.accountId),
    uniqueIndex("finance_holdings_account_symbol_date_idx").on(t.accountId, t.symbol, t.asOf),
  ]
);
