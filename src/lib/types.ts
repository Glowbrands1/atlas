/**
 * Shared client-side shapes for API payloads — one definition instead of
 * per-page copies that drift.
 */

/** /api/status payload (shell status dot + settings Brain card). */
export interface Status {
  providers: { id: string; available: boolean }[];
  memory: { memories: number; projects: number; preferences: number };
}

/** A memories-table row as the APIs return it. */
export interface MemoryItem {
  id: number;
  content: string;
  category: string;
  source: string;
  importance: number;
  createdAt: string;
  updatedAt: string;
}

/** A schedule_events row as /api/events and /api/overview return it. */
export interface CalEvent {
  id: number;
  title: string;
  startsAt: string;
  endsAt: string | null;
  notes: string;
  recurrence: string | null;
  /** Display name of the calendar it came from ("" = added by hand or by ATLAS). */
  calendar?: string;
  calendarId?: string | null;
  accessRole?: string | null;
  /** a.113: own | shared | public, decided server-side (src/lib/calendar-owner.ts). */
  kind?: "own" | "shared" | "public";
}
