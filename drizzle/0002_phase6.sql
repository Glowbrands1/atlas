-- Phase 6: Google OAuth accounts, temporary chats, calendar provenance

CREATE TABLE IF NOT EXISTS "google_accounts" (
  "id" serial PRIMARY KEY NOT NULL,
  "email" text NOT NULL UNIQUE,
  "label" text NOT NULL DEFAULT '',
  "refresh_token" text NOT NULL,
  "scopes" text NOT NULL DEFAULT '',
  "status" text NOT NULL DEFAULT 'connected',
  "last_synced_at" timestamp,
  "last_event_count" integer NOT NULL DEFAULT 0,
  "connected_at" timestamp NOT NULL DEFAULT now()
);

ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "is_temporary" boolean NOT NULL DEFAULT false;

ALTER TABLE "schedule_events" ADD COLUMN IF NOT EXISTS "calendar" text NOT NULL DEFAULT '';
ALTER TABLE "schedule_events" ADD COLUMN IF NOT EXISTS "external_id" text;

CREATE INDEX IF NOT EXISTS "events_external_idx" ON "schedule_events" ("external_id");
