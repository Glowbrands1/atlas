import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

/**
 * a.77 - first tests for google.ts, the last never-read file in src/lib.
 *
 * Everything network-facing needs Google on the wire; what can be tested off
 * it is what fails silently:
 *
 *  - oauthUrl / redirectUri, which decide whether a reconnect flow works at
 *    all. A wrong scope list or redirect does not throw - it comes back from
 *    Google as a consent screen that quietly grants less than ATLAS needs, and
 *    that surfaces weeks later as "gmail send failed (403)".
 *  - b64url, which every outbound email rides on - including the morning
 *    brief's SMS. Standard base64 with + / = is a silent 400 at Gmail.
 *  - eventStart / eventEnd, which decide when the Owner's calendar THINKS an event
 *    is. These found a real (parked) quirk: the all-day anchor is pinned at
 *    -05:00, which is only Central during daylight time.
 */

vi.mock("@/db", () => ({ db: {}, googleAccounts: {}, scheduleEvents: {} }));
vi.mock("drizzle-orm", () => ({
  and: () => ({}), eq: () => ({}), gte: () => ({}), isNotNull: () => ({}),
  sql: () => ({}),
}));

const {
  GOOGLE_SCOPES,
  googleConfigured,
  redirectUri,
  oauthUrl,
  b64url,
  buildMime,
  eventStart,
  eventEnd,
  pickCalendars,
} = await import("../google");

const KEYS = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_BASE"];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  process.env.GOOGLE_CLIENT_ID = "client-123.apps.googleusercontent.com";
  process.env.GOOGLE_CLIENT_SECRET = "shh";
  delete process.env.GOOGLE_REDIRECT_BASE;
});

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

// ------------------------------------------------------------- configuration

describe("googleConfigured", () => {
  it("needs BOTH halves of the credential", () => {
    expect(googleConfigured()).toBe(true);
    delete process.env.GOOGLE_CLIENT_SECRET;
    expect(googleConfigured()).toBe(false);
    process.env.GOOGLE_CLIENT_SECRET = "shh";
    delete process.env.GOOGLE_CLIENT_ID;
    expect(googleConfigured()).toBe(false);
  });
});

describe("redirectUri", () => {
  it("defaults to the production origin", () => {
    expect(redirectUri()).toBe("https://atlas.example.com/api/google/callback");
  });

  it("follows GOOGLE_REDIRECT_BASE when set - the custom-domain escape hatch", () => {
    process.env.GOOGLE_REDIRECT_BASE = "https://atlas.example.com";
    expect(redirectUri()).toBe("https://atlas.example.com/api/google/callback");
  });
});

// ------------------------------------------------------------------ oauthUrl

describe("oauthUrl", () => {
  it("points at Google's v2 auth endpoint with the app's client id", () => {
    const u = new URL(oauthUrl("state-1"));
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("client_id")).toBe("client-123.apps.googleusercontent.com");
    expect(u.searchParams.get("redirect_uri")).toBe(redirectUri());
    expect(u.searchParams.get("response_type")).toBe("code");
  });

  it("always asks for offline access AND forced consent - the refresh-token pair", () => {
    // access_type=offline without prompt=consent silently returns NO refresh
    // token on any re-connect, and the account dies at the first expiry.
    const u = new URL(oauthUrl("s"));
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
  });

  it("requests exactly the three scopes ATLAS is built on", () => {
    const u = new URL(oauthUrl("s"));
    expect(u.searchParams.get("scope")?.split(" ").sort()).toEqual(
      [...GOOGLE_SCOPES].sort()
    );
    expect(GOOGLE_SCOPES).toHaveLength(3);
  });

  it("round-trips the state parameter exactly, however hostile", () => {
    // state is the CSRF token; a mangled one fails the callback silently.
    const state = "st/ate+&?=especial#";
    const u = new URL(oauthUrl(state));
    expect(u.searchParams.get("state")).toBe(state);
  });

  it("carries the login hint only when one is given", () => {
    expect(new URL(oauthUrl("s", "owner@example.com")).searchParams.get("login_hint"))
      .toBe("owner@example.com");
    expect(new URL(oauthUrl("s")).searchParams.get("login_hint")).toBeNull();
  });
});

// -------------------------------------------------------------------- b64url

describe("b64url", () => {
  it("is RFC 4648 base64url: - and _ instead of + and /, no padding", () => {
    // 0xfb 0xef -> "++8=" in standard base64; every special comes out at once.
    const tricky = Buffer.from([0xfb, 0xef, 0xbe]).toString("binary");
    const out = b64url(tricky);
    expect(out).not.toMatch(/[+/=]/);
  });

  it("encodes a real RFC 2822 message decodably", () => {
    const msg = "From: <a@b.c>\r\nTo: d@e.f\r\n\r\nhello the Owner";
    const out = b64url(msg);
    expect(out).not.toMatch(/[+/=]/);
    const back = Buffer.from(out.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString();
    expect(back).toBe(msg);
  });

  it("handles the empty string", () => {
    expect(b64url("")).toBe("");
  });
});

// -------------------------------------------------------------------- buildMime (a.99)

describe("buildMime", () => {
  const base = { fromEmail: "atlas@x.com", to: "owner@x.com", subject: "Watch", body: "plain" };

  it("without html it is the plain message it always was", () => {
    const m = buildMime(base);
    expect(m).toContain("Content-Type: text/plain; charset=utf-8");
    expect(m).not.toContain("multipart");
    expect(m.endsWith("\r\n\r\nplain")).toBe(true);
  });

  it("with html it is multipart/alternative, plain half first, html half last", () => {
    const m = buildMime({ ...base, html: "<b>rich</b>", fromName: "the Owner (via ATLAS)" });
    expect(m).toContain('Content-Type: multipart/alternative; boundary="');
    expect(m).toContain("MIME-Version: 1.0");
    expect(m).toContain('From: "the Owner (via ATLAS)" <atlas@x.com>');
    const plainAt = m.indexOf("Content-Type: text/plain");
    const htmlAt = m.indexOf("Content-Type: text/html");
    expect(plainAt).toBeGreaterThan(-1);
    expect(htmlAt).toBeGreaterThan(plainAt);
    expect(m).toContain("<b>rich</b>");
    expect(m.trimEnd().endsWith("--")).toBe(true); // closing boundary
  });

  it("a body that contains the boundary forces a longer one", () => {
    const m = buildMime({ ...base, body: "atlas-alt-9f2c1b", html: "<i>x</i>" });
    const boundary = m.match(/boundary="([^"]+)"/)![1];
    expect(boundary).not.toBe("atlas-alt-9f2c1b");
    expect(m.split(`--${boundary}`).length).toBe(4); // two parts + close
  });
});

// ------------------------------------------------------- event time handling

describe("eventStart / eventEnd", () => {
  it("uses the precise dateTime when Google provides one", () => {
    const d = eventStart({ id: "e", start: { dateTime: "2026-08-21T14:30:00-05:00" } });
    expect(d?.toISOString()).toBe("2026-08-21T19:30:00.000Z");
  });

  it("prefers dateTime over date when both are present", () => {
    const d = eventStart({
      id: "e",
      start: { dateTime: "2026-08-21T14:30:00-05:00", date: "2026-08-21" },
    });
    expect(d?.toISOString()).toBe("2026-08-21T19:30:00.000Z");
  });

  it("anchors an all-day event at 9 AM -05:00 - exact in summer, one hour off in winter", () => {
    // Documented behaviour, not endorsement: the offset is hard-coded, so in
    // January (CST, -06:00) this instant is 8 AM Central, not 9. Parked in
    // the queue; this test pins what the code DOES so a fix is visible.
    const d = eventStart({ id: "e", start: { date: "2026-08-21" } });
    expect(d?.toISOString()).toBe("2026-08-21T14:00:00.000Z");
  });

  it("is null with no start at all - the caller's skip signal", () => {
    expect(eventStart({ id: "e" })).toBeNull();
    expect(eventStart({ id: "e", start: {} })).toBeNull();
  });

  it("ends only what has a real end time - all-day events get null", () => {
    expect(eventEnd({ id: "e", end: { dateTime: "2026-08-21T15:00:00Z" } })?.toISOString())
      .toBe("2026-08-21T15:00:00.000Z");
    expect(eventEnd({ id: "e", end: { date: "2026-08-22" } })).toBeNull();
    expect(eventEnd({ id: "e" })).toBeNull();
  });
});

// ------------------------------------------------------------ pickCalendars

describe("pickCalendars", () => {
  // a.113 - where "whose calendar is this?" is kept or lost. The Owner's
  // partner shares calendars named like theirs; accessRole is the only field
  // that tells them apart, and until now it was dropped here.
  const items = [
    { id: "owner.personal@example.com", summary: "owner.personal@example.com", accessRole: "owner", primary: true, selected: true },
    { id: "aaa@group.calendar.google.com", summary: "Work", accessRole: "owner", selected: true },
    { id: "bbb@group.calendar.google.com", summary: "Work", accessRole: "writer", selected: true },
    { id: "ccc@group.calendar.google.com", summary: "Hidden", accessRole: "owner", selected: false },
    { id: "ddd@group.calendar.google.com", summary: "Real name", summaryOverride: "My nickname", accessRole: "reader" },
    { id: "eee@group.calendar.google.com", accessRole: "reader" },
    { id: "en.usa#holiday@group.v.calendar.google.com", summary: "Holidays in United States", accessRole: "reader" },
  ];

  it("keeps accessRole and primary for every calendar it returns", () => {
    const picked = pickCalendars(items);
    const byId = Object.fromEntries(picked.map((c) => [c.id, c]));
    expect(byId["aaa@group.calendar.google.com"].accessRole).toBe("owner");
    expect(byId["bbb@group.calendar.google.com"].accessRole).toBe("writer");
    expect(byId["owner.personal@example.com"].primary).toBe(true);
    expect(byId["aaa@group.calendar.google.com"].primary).toBe(false);
  });

  it("two calendars with the SAME name stay two calendars", () => {
    const works = pickCalendars(items).filter((c) => c.summary === "Work");
    expect(works.map((c) => c.accessRole).sort()).toEqual(["owner", "writer"]);
  });

  it("still skips calendars hidden in Google's own sidebar (selected: false)", () => {
    expect(pickCalendars(items).some((c) => c.id === "ccc@group.calendar.google.com")).toBe(false);
  });

  it("prefers the Owner's own nickname, falls back to the name, then the id", () => {
    const byId = Object.fromEntries(pickCalendars(items).map((c) => [c.id, c]));
    expect(byId["ddd@group.calendar.google.com"].summary).toBe("My nickname");
    expect(byId["eee@group.calendar.google.com"].summary).toBe("eee@group.calendar.google.com");
  });

  it("a missing accessRole is null, never a made-up value", () => {
    const [c] = pickCalendars([{ id: "x@group.calendar.google.com", summary: "X" }]);
    expect(c.accessRole).toBeNull();
  });

  it("shrugs at garbage - not an array, items without ids", () => {
    expect(pickCalendars(undefined)).toEqual([]);
    expect(pickCalendars(null)).toEqual([]);
    expect(pickCalendars("nope")).toEqual([]);
    expect(pickCalendars([null, 42, { summary: "no id" }, { id: "" }])).toEqual([]);
  });
});
