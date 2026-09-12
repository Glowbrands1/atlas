import { describe, it, expect } from "vitest";
import { formatWeeklyDigest, type WeeklyDigestData, type DigestEvent } from "../weeklybrief";
import { SHARED_CALENDAR_RULE } from "../calendar-owner";

/**
 * The Sunday brief is prose the brain writes from THIS text. What matters is
 * that the text cannot mislead her: every one of the next seven days appears
 * (so an empty day reads as "nothing scheduled", not as a day she forgot),
 * shared calendars sit under their own heading with the rule attached, and
 * an all-day event is not read out as "12:00 AM".
 */

// Sunday 2026-09-06, 6:00 AM Central.
const NOW = new Date("2026-09-06T11:00:00Z");
const chi = (day: string, hm: string) => new Date(`${day}T${hm}:00-05:00`); // CDT

const ev = (title: string, startsAt: Date, extra: Partial<DigestEvent> = {}): DigestEvent => ({
  title,
  startsAt,
  endsAt: null,
  calendar: "",
  kind: "own",
  ...extra,
});

const base: WeeklyDigestData = {
  now: NOW,
  pastEvents: [ev("D Group", chi("2026-09-05", "07:00"), { calendar: "Personal" })],
  nextEvents: [
    ev("Gym", chi("2026-09-07", "05:30"), { endsAt: chi("2026-09-07", "06:30") }),
    ev("Team sync", chi("2026-09-07", "09:00"), { calendar: "Work" }),
    ev("Labor Day off", chi("2026-09-10", "00:00"), { endsAt: chi("2026-09-11", "00:00") }),
  ],
  sharedNext: [ev("a contact dentist", chi("2026-09-08", "14:00"), { kind: "shared", calendar: "Appointments" })],
  publicNext: [],
  learned: [{ content: "Owner takes Sunday as a rest day.", category: "preference", createdAt: NOW }],
  todosDone: [{ text: "Renew tags", doneAt: "2026-09-03T15:00:00Z" }],
  todosOpen: [{ text: "Call the dentist" }],
  automationsRan: [{ name: "Morning brief", lastRunAt: new Date("2026-09-06T11:00:00Z") }],
};

describe("formatWeeklyDigest", () => {
  const text = formatWeeklyDigest(base);

  it("lists all seven upcoming days, marking empty ones", () => {
    expect(text).toContain("Sun, Sep 6 (today): nothing scheduled");
    expect(text).toContain("Mon, Sep 7: 5:30 AM–6:30 AM: Gym; 9:00 AM: Team sync (Work)");
    expect(text).toContain("Tue, Sep 8: nothing scheduled");
    expect(text).toContain("Sat, Sep 12: nothing scheduled");
    // exactly seven day lines in the ahead section
    const ahead = text.split("NEXT 7 DAYS — their calendar, day by day")[1].split("\n\n")[0];
    expect(ahead.trim().split("\n").filter((l) => l.startsWith("- ")).length).toBe(7);
  });

  it("reads an all-day event as all day, not midnight", () => {
    expect(text).toContain("Thu, Sep 10: all day: Labor Day off");
    expect(text).not.toContain("12:00 AM: Labor Day off");
  });

  it("keeps shared events out of their week and under the rule", () => {
    const [own, shared] = text.split("on SHARED calendars");
    expect(own).not.toContain("a contact dentist");
    expect(shared).toContain("a contact dentist");
    expect(shared).toContain(SHARED_CALENDAR_RULE);
  });

  it("carries what ATLAS learned, what got done and what is open", () => {
    expect(text).toContain("[preference] Owner takes Sunday as a rest day.");
    expect(text).toContain("Renew tags (Thu, Sep 3)");
    expect(text).toContain("STILL OPEN on their to-do list (1)");
    expect(text).toContain("- Call the dentist");
    expect(text).toContain("Morning brief — last Sun, Sep 6");
  });

  it("says so plainly when a week is empty instead of omitting sections", () => {
    const empty = formatWeeklyDigest({
      ...base,
      pastEvents: [],
      nextEvents: [],
      sharedNext: [],
      learned: [],
      todosDone: [],
      todosOpen: [],
      automationsRan: [],
    });
    expect(empty).toContain("nothing on their own calendars");
    expect(empty).toContain("nothing new was recorded this week");
    expect(empty).toContain("none checked off");
    expect(empty).toContain("list is clear");
    expect(empty).not.toContain("SHARED calendars");
  });
});
