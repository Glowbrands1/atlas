import { describe, it, expect } from "vitest";
import {
  calendarKind,
  eventOwnerTag,
  isPublicCalendarId,
  SHARED_CALENDAR_RULE,
} from "../calendar-owner";

/**
 * a.113 - whose calendar is this?
 *
 * The bug these pin: the Owner's partner shares calendars named exactly like
 * their ("Work", "School", "Family"), and every reader presented her day as theirs.
 * The verdict below is the one thing the brain, the Today page, the calendar
 * page and the edit/cancel matcher all lean on, so it is tested at the edges
 * where a wrong answer is silent - a shared event read as theirs, or their own
 * event read as someone else's and dropped from their day.
 */

const OWN_EMAILS = ["owner.personal@example.com"];

describe("calendarKind", () => {
  it("a calendar the account OWNS is the Owner's", () => {
    expect(
      calendarKind(
        { calendarId: "abc123@group.calendar.google.com", accessRole: "owner" },
        OWN_EMAILS
      )
    ).toBe("own");
  });

  it("a calendar shared WITH them (writer) is somebody else's", () => {
    expect(
      calendarKind(
        { calendarId: "def456@group.calendar.google.com", accessRole: "writer" },
        OWN_EMAILS
      )
    ).toBe("shared");
  });

  it("reader and freeBusyReader are shared too", () => {
    expect(calendarKind({ calendarId: "x@group.calendar.google.com", accessRole: "reader" })).toBe("shared");
    expect(calendarKind({ calendarId: "x@group.calendar.google.com", accessRole: "freeBusyReader" })).toBe("shared");
  });

  it("the partner's PRIMARY calendar (id = her address) is shared", () => {
    expect(
      calendarKind(
        { calendarId: "other.person@gmail.com", accessRole: "reader" },
        OWN_EMAILS
      )
    ).toBe("shared");
  });

  it("their own primary seen from another connected account is still their", () => {
    // The work account sees the personal calendar as "shared", but the id is
    // the personal address, which is a connected account - so it is theirs.
    expect(
      calendarKind(
        { calendarId: "owner.personal@example.com", accessRole: "reader" },
        OWN_EMAILS
      )
    ).toBe("own");
  });

  it("is case-insensitive on both the role and the address", () => {
    expect(calendarKind({ calendarId: "X@g.com", accessRole: "OWNER" })).toBe("own");
    expect(
      calendarKind({ calendarId: "Owner.Personal@Example.com", accessRole: "writer" }, OWN_EMAILS)
    ).toBe("own");
  });

  it("an unknown role is read as the Owner's - yesterday's rows keep yesterday's meaning", () => {
    // Synced before access_role existed, or added by hand / by ATLAS. None of
    // those were ever anybody else's, and the next sync fills the column in.
    expect(calendarKind({ calendarId: "abc@group.calendar.google.com", accessRole: null })).toBe("own");
    expect(calendarKind({ calendarId: "abc@group.calendar.google.com", accessRole: "" })).toBe("own");
    expect(calendarKind({ calendarId: null, accessRole: null })).toBe("own");
    expect(calendarKind({})).toBe("own");
  });

  it("Google's public feeds are neither their nor anybody's", () => {
    expect(
      calendarKind({ calendarId: "en.usa#holiday@group.v.calendar.google.com", accessRole: "reader" })
    ).toBe("public");
    expect(
      calendarKind({ calendarId: "sports-feed@group.v.calendar.google.com", accessRole: "reader" })
    ).toBe("public");
  });

  it("public wins over role - a holiday feed the account somehow owns is still public", () => {
    expect(
      calendarKind({ calendarId: "en.usa#holiday@group.v.calendar.google.com", accessRole: "owner" })
    ).toBe("public");
  });
});

describe("isPublicCalendarId", () => {
  it("recognises the two shapes Google uses", () => {
    expect(isPublicCalendarId("en.usa#holiday@group.v.calendar.google.com")).toBe(true);
    expect(isPublicCalendarId("abc@group.v.calendar.google.com")).toBe(true);
  });
  it("does not confuse an ordinary secondary calendar with a public one", () => {
    // group.calendar.google.com (no .v.) is what every personal secondary
    // calendar uses - "Work", "School", "Family". Those are somebody's.
    expect(isPublicCalendarId("abc@group.calendar.google.com")).toBe(false);
    expect(isPublicCalendarId("owner.personal@example.com")).toBe(false);
    expect(isPublicCalendarId("")).toBe(false);
    expect(isPublicCalendarId(null)).toBe(false);
  });
});

describe("eventOwnerTag", () => {
  it("is EMPTY for the Owner's own - their schedule reads exactly as before", () => {
    expect(eventOwnerTag("own", "Work")).toBe("");
  });
  it("names the shared calendar and says whose it is not", () => {
    const tag = eventOwnerTag("shared", "Work");
    expect(tag).toContain("SHARED");
    expect(tag).toContain('"Work"');
    expect(tag).toMatch(/not .+'s\]$/);
  });
  it("copes with a shared calendar that has no display name", () => {
    const tag = eventOwnerTag("shared", "");
    expect(tag).toContain("SHARED calendar");
    expect(tag).not.toContain('""');
  });
  it("marks public feeds without calling them anybody's", () => {
    const tag = eventOwnerTag("public", "Holidays in United States");
    expect(tag).toContain("public calendar");
    expect(tag).not.toContain("SHARED");
  });
});

describe("SHARED_CALENDAR_RULE", () => {
  it("tells the brain the three things that matter: not theirs, not in their brief, never edit by title", () => {
    expect(SHARED_CALENDAR_RULE).toMatch(/NOT .+'s commitments/);
    expect(SHARED_CALENDAR_RULE).toMatch(/morning brief/i);
    expect(SHARED_CALENDAR_RULE).toMatch(/never\s+edit or cancel/i);
  });
  it("mentions the SHARED marker it is explaining, so the two cannot drift apart", () => {
    expect(SHARED_CALENDAR_RULE).toContain("SHARED");
    expect(eventOwnerTag("shared", "x")).toContain("SHARED");
  });
});
