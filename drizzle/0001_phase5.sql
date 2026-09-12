-- v0.5 Phase 5: channels, outbox, calendar sources, council
CREATE TABLE IF NOT EXISTS "channels" (
  "id" serial PRIMARY KEY NOT NULL,
  "kind" text NOT NULL,
  "label" text NOT NULL,
  "address" text NOT NULL UNIQUE,
  "transport" text NOT NULL,
  "is_self" boolean DEFAULT true NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "outbox" (
  "id" serial PRIMARY KEY NOT NULL,
  "channel_id" integer REFERENCES "channels"("id") ON DELETE set null,
  "to_address" text NOT NULL,
  "subject" text DEFAULT '' NOT NULL,
  "body" text NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "error" text,
  "source" text DEFAULT 'atlas' NOT NULL,
  "approved_at" timestamp,
  "sent_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "outbox_status_idx" ON "outbox" ("status");

CREATE TABLE IF NOT EXISTS "calendar_sources" (
  "id" serial PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "url" text NOT NULL UNIQUE,
  "enabled" boolean DEFAULT true NOT NULL,
  "last_synced_at" timestamp,
  "last_count" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "council_sessions" (
  "id" serial PRIMARY KEY NOT NULL,
  "question" text NOT NULL,
  "mode" text DEFAULT 'solo' NOT NULL,
  "conversation_id" integer REFERENCES "conversations"("id") ON DELETE set null,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "council_turns" (
  "id" serial PRIMARY KEY NOT NULL,
  "session_id" integer NOT NULL REFERENCES "council_sessions"("id") ON DELETE cascade,
  "speaker" text NOT NULL,
  "model" text DEFAULT '' NOT NULL,
  "role" text DEFAULT 'advisor' NOT NULL,
  "content" text NOT NULL,
  "ok" boolean DEFAULT true NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "council_turns_session_idx" ON "council_turns" ("session_id");
