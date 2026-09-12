-- Phase 7 (v0.7): calendar write-side.
-- Which Google calendar an event lives on, so ATLAS can edit/cancel it there.
ALTER TABLE "schedule_events" ADD COLUMN IF NOT EXISTS "calendar_id" text;
