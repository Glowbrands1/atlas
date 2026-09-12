/** Minimal ICS calendar parser — VEVENT summary/start/end/description + RRULE FREQ. */

export interface ParsedIcsEvent {
  title: string;
  startsAt: Date;
  endsAt: Date | null;
  notes: string;
  recurrence: string | null;
}

/** US/Central UTC offset for a given month (CDT −5 / CST −6, by month). */
function centralOffset(mo: number): string {
  return mo >= 3 && mo <= 10 ? "-05:00" : "-06:00";
}

function parseIcsDate(raw: string): Date | null {
  const v = raw.trim();
  let m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (m) {
    const [, y, mo, d, h, mi, s, z] = m;
    const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}${z ? "Z" : centralOffset(Number(mo))}`;
    const date = new Date(iso);
    return isNaN(date.getTime()) ? null : date;
  }
  m = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) {
    const [, y, mo, d] = m;
    const date = new Date(`${y}-${mo}-${d}T09:00:00${centralOffset(Number(mo))}`);
    return isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function unescapeIcs(s: string): string {
  return s
    .replace(/\\n/gi, " · ")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

export function parseIcs(text: string): ParsedIcsEvent[] {
  // Unfold continuation lines (newline followed by space/tab)
  const unfolded = text.replace(/\r?\n[ \t]/g, "");
  const lines = unfolded.split(/\r?\n/);
  const events: ParsedIcsEvent[] = [];
  let cur: Record<string, string> | null = null;

  for (const line of lines) {
    if (line.startsWith("BEGIN:VEVENT")) {
      cur = {};
      continue;
    }
    if (line.startsWith("END:VEVENT")) {
      if (cur?.SUMMARY && cur?.DTSTART) {
        const startsAt = parseIcsDate(cur.DTSTART);
        if (startsAt) {
          let freq = cur.RRULE?.match(/FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/i)?.[1];
          // A recurrence that already ended (UNTIL in the past) is not recurring anymore.
          const until = cur.RRULE?.match(/UNTIL=(\d{8}(?:T\d{6}Z?)?)/i)?.[1];
          if (freq && until) {
            const untilDate = parseIcsDate(until);
            if (untilDate && untilDate.getTime() < Date.now()) freq = undefined;
          }
          if (freq?.toUpperCase() === "YEARLY") freq = undefined; // stored as one-off on its date
          events.push({
            title: unescapeIcs(cur.SUMMARY).slice(0, 200),
            startsAt,
            endsAt: cur.DTEND ? parseIcsDate(cur.DTEND) : null,
            notes: cur.DESCRIPTION ? unescapeIcs(cur.DESCRIPTION).slice(0, 500) : "",
            recurrence: freq ? freq.toLowerCase() : null,
          });
        }
      }
      cur = null;
      continue;
    }
    if (!cur) continue;
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const keyPart = line.slice(0, idx); // may carry params, e.g. DTSTART;TZID=...
    const value = line.slice(idx + 1);
    const key = keyPart.split(";")[0].toUpperCase();
    if (["SUMMARY", "DTSTART", "DTEND", "DESCRIPTION", "RRULE"].includes(key)) {
      cur[key] = value;
    }
  }
  return events;
}
