import { db, googleAccounts, scheduleEvents } from "@/db";
import { and, eq, gte, isNotNull, sql } from "drizzle-orm";

/**
 * Google integration — OAuth2 (refresh-token flow), Calendar read, Gmail send.
 *
 * One connection per Google account (the Owner has two: personal + work).
 * - Calendar: every calendar visible to the account (family, work, shared)
 *   syncs into schedule_events with `singleEvents=true`, so recurring events
 *   arrive already expanded (RRULE/BYDAY/EXDATE handled by Google).
 * - Gmail: messages send via the Gmail API — no app passwords needed.
 *
 * Scopes requested: calendar (read/write for the coming write-side),
 * gmail.send, gmail.readonly (inbound triage later).
 */

export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.readonly",
];

const TOKEN_URL = "https://oauth2.googleapis.com/token";

export function googleConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

export function redirectUri(): string {
  const base = process.env.GOOGLE_REDIRECT_BASE ?? "https://atlas.example.com";
  return `${base}/api/google/callback`;
}

export function oauthUrl(state: string, loginHint?: string): string {
  const p = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID ?? "",
    redirect_uri: redirectUri(),
    response_type: "code",
    access_type: "offline",
    prompt: "consent", // always mint a refresh token
    include_granted_scopes: "true",
    scope: GOOGLE_SCOPES.join(" "),
    state,
  });
  if (loginHint) p.set("login_hint", loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${p.toString()}`;
}

export async function exchangeCode(code: string): Promise<{
  refreshToken: string | null;
  accessToken: string;
  scopes: string;
}> {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: process.env.GOOGLE_CLIENT_ID ?? "",
      client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      redirect_uri: redirectUri(),
      grant_type: "authorization_code",
    }),
  });
  if (!res.ok) throw new Error(`token exchange failed: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return {
    refreshToken: data.refresh_token ?? null,
    accessToken: data.access_token,
    scopes: data.scope ?? "",
  };
}

/** Access-token cache per account (serverless instance lifetime). */
const tokenCache = new Map<string, { token: string; expiresAt: number }>();

export async function accessTokenFor(accountEmail: string): Promise<string> {
  const cached = tokenCache.get(accountEmail);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  const [acct] = await db
    .select()
    .from(googleAccounts)
    .where(eq(googleAccounts.email, accountEmail))
    .limit(1);
  if (!acct) throw new Error(`no connected Google account for ${accountEmail}`);

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: acct.refreshToken,
      client_id: process.env.GOOGLE_CLIENT_ID ?? "",
      client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) {
    const body = (await res.text()).slice(0, 300);
    await db
      .update(googleAccounts)
      .set({ status: "error" })
      .where(eq(googleAccounts.id, acct.id));
    throw new Error(`refresh failed for ${accountEmail}: ${body}`);
  }
  const data = await res.json();
  tokenCache.set(accountEmail, {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  });
  if (acct.status !== "connected")
    await db
      .update(googleAccounts)
      .set({ status: "connected" })
      .where(eq(googleAccounts.id, acct.id));
  return data.access_token;
}

export async function whoAmI(accessToken: string): Promise<string> {
  // gmail profile — covered by gmail.readonly, no extra identity scope needed
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok)
    throw new Error(`profile lookup failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return String(data.emailAddress ?? "").toLowerCase();
}

export async function connectedAccounts() {
  return db.select().from(googleAccounts).orderBy(googleAccounts.id);
}

// ── Calendar ────────────────────────────────────────────────────────

export interface GEvent {
  id: string;
  summary?: string;
  description?: string;
  status?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
}

/**
 * Exported for test since a.77. The all-day branch pins 09:00 at a HARD-CODED
 * -05:00 offset - "Central-ish" is only exact during daylight time; in winter
 * (CST, -06:00) an all-day event renders as 8 AM Central, not 9. Documented
 * in the queue's parked list rather than changed blind.
 */
export function eventStart(e: GEvent): Date | null {
  if (e.start?.dateTime) return new Date(e.start.dateTime);
  if (e.start?.date) return new Date(`${e.start.date}T09:00:00-05:00`); // all-day, Central-ish morning
  return null;
}

/** Exported for test since a.77. */
export function eventEnd(e: GEvent): Date | null {
  if (e.end?.dateTime) return new Date(e.end.dateTime);
  return null;
}

export interface CalendarPick {
  id: string;
  summary: string;
  /** Google's accessRole: owner | writer | reader | freeBusyReader. Null if Google omitted it. */
  accessRole: string | null;
  primary: boolean;
}

/**
 * The calendars one account syncs, from Google's calendarList response.
 * Exported for test: this is where "whose calendar is this?" is either kept
 * or lost. accessRole is the one field that separates the Owner's own "Work"
 * from a "Work" somebody shares with them, and until a.113 it was dropped on
 * the floor right here.
 */
export function pickCalendars(items: unknown): CalendarPick[] {
  if (!Array.isArray(items)) return [];
  const out: CalendarPick[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const c = raw as {
      id?: unknown;
      selected?: unknown;
      summaryOverride?: unknown;
      summary?: unknown;
      accessRole?: unknown;
      primary?: unknown;
    };
    if (typeof c.id !== "string" || !c.id) continue;
    // Hidden in Google's own sidebar - the Owner does not see it there either.
    if (c.selected === false) continue;
    const summary =
      typeof c.summaryOverride === "string" && c.summaryOverride
        ? c.summaryOverride
        : typeof c.summary === "string" && c.summary
          ? c.summary
          : c.id;
    out.push({
      id: c.id,
      summary,
      accessRole:
        typeof c.accessRole === "string" && c.accessRole ? c.accessRole : null,
      primary: c.primary === true,
    });
  }
  return out;
}

/**
 * Every connected account's address. A primary calendar's id IS its address,
 * which is how calendar-owner.ts knows the Owner's personal calendar is still
 * their when their work account sees it as "shared". Never throws: an empty list
 * only means that one cross-account case falls back to Google's role.
 */
export async function connectedAccountEmails(): Promise<string[]> {
  try {
    const rows = await db
      .select({ email: googleAccounts.email })
      .from(googleAccounts);
    return rows.map((r) => r.email.toLowerCase());
  } catch {
    return [];
  }
}

export interface GoogleSyncResult {
  account: string;
  ok: boolean;
  calendars: number;
  events: number;
  added: number;
  updated: number;
  removed: number;
  error?: string;
}

/** Sync every calendar of one connected account into schedule_events. */
export async function syncGoogleAccount(email: string): Promise<GoogleSyncResult> {
  const base: GoogleSyncResult = {
    account: email,
    ok: false,
    calendars: 0,
    events: 0,
    added: 0,
    updated: 0,
    removed: 0,
  };
  try {
    const token = await accessTokenFor(email);
    const calRes = await fetch(
      "https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=50",
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!calRes.ok) throw new Error(`calendarList ${calRes.status}`);
    const calData = await calRes.json();
    const calendars = pickCalendars(calData.items);
    base.calendars = calendars.length;

    const timeMin = new Date(Date.now() - 86400_000).toISOString();
    const timeMax = new Date(Date.now() + 90 * 86400_000).toISOString();
    const seenIds = new Set<string>();

    for (const cal of calendars) {
      // Skip the giant readonly holiday feeds' noise? No — keep them, the Owner sees them in Google too.
      let pageToken: string | undefined;
      do {
        const p = new URLSearchParams({
          singleEvents: "true", // expands recurrence — RRULE/BYDAY/EXDATE solved by Google
          orderBy: "startTime",
          timeMin,
          timeMax,
          maxResults: "250",
        });
        if (pageToken) p.set("pageToken", pageToken);
        const evRes = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal.id)}/events?${p}`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (!evRes.ok) break; // some subscribed calendars forbid event listing — skip quietly
        const evData = await evRes.json();
        for (const e of (evData.items ?? []) as GEvent[]) {
          if (e.status === "cancelled") continue;
          const startsAt = eventStart(e);
          if (!startsAt || !e.summary) continue;
          base.events++;
          const externalId = `g:${email}:${e.id}`;
          seenIds.add(externalId);
          const values = {
            title: e.summary.slice(0, 200),
            startsAt,
            endsAt: eventEnd(e),
            notes: (e.description ?? "").slice(0, 500),
            recurrence: null,
            calendar: cal.summary.slice(0, 80),
            externalId,
            calendarId: cal.id, // write-side target for edits/cancels
            accessRole: cal.accessRole, // a.113: whose calendar - see calendar-owner.ts
          };
          const [existing] = await db
            .select({
              id: scheduleEvents.id,
              title: scheduleEvents.title,
              startsAt: scheduleEvents.startsAt,
              endsAt: scheduleEvents.endsAt,
              notes: scheduleEvents.notes,
              calendar: scheduleEvents.calendar,
              calendarId: scheduleEvents.calendarId,
              accessRole: scheduleEvents.accessRole,
            })
            .from(scheduleEvents)
            .where(eq(scheduleEvents.externalId, externalId))
            .limit(1);
          if (existing) {
            // a.18: write only when something actually moved. The calendar
            // page re-syncs once a minute while it is open (the Owner's ask), and
            // a blind UPDATE of every row on every pass would churn the
            // table and make "did anything change?" unanswerable.
            const same =
              existing.title === values.title &&
              existing.startsAt.getTime() === values.startsAt.getTime() &&
              (existing.endsAt?.getTime() ?? null) ===
                (values.endsAt?.getTime() ?? null) &&
              existing.notes === values.notes &&
              existing.calendar === values.calendar &&
              (existing.calendarId ?? "") === values.calendarId &&
              (existing.accessRole ?? null) === values.accessRole;
            if (!same) {
              await db
                .update(scheduleEvents)
                .set(values)
                .where(eq(scheduleEvents.id, existing.id));
              base.updated++;
            }
          } else {
            await db.insert(scheduleEvents).values(values);
            base.added++;
          }
        }
        pageToken = evData.nextPageToken;
      } while (pageToken);
    }

    // Remove future events this account previously synced that no longer exist (declined/deleted).
    const stale = await db
      .select({ id: scheduleEvents.id, externalId: scheduleEvents.externalId })
      .from(scheduleEvents)
      .where(
        and(
          isNotNull(scheduleEvents.externalId),
          sql`${scheduleEvents.externalId} like ${`g:${email}:%`}`,
          gte(scheduleEvents.startsAt, new Date())
        )
      );
    for (const s of stale) {
      if (s.externalId && !seenIds.has(s.externalId)) {
        await db.delete(scheduleEvents).where(eq(scheduleEvents.id, s.id));
        base.removed++;
      }
    }

    await db
      .update(googleAccounts)
      .set({ lastSyncedAt: new Date(), lastEventCount: base.events, status: "connected" })
      .where(eq(googleAccounts.email, email));
    base.ok = true;
    return base;
  } catch (err) {
    base.error = err instanceof Error ? err.message : "sync failed";
    return base;
  }
}

/** Sync all connected Google accounts. Never throws. */
export async function syncAllGoogleAccounts(): Promise<GoogleSyncResult[]> {
  try {
    if (!googleConfigured()) return [];
    const accts = await connectedAccounts();
    const out: GoogleSyncResult[] = [];
    for (const a of accts) out.push(await syncGoogleAccount(a.email));
    return out;
  } catch (err) {
    console.error("google sync failed", err);
    return [];
  }
}

// ── Gmail ───────────────────────────────────────────────────────────

/**
 * Exported for test since a.77: RFC 4648 base64url, no padding. Gmail
 * rejects standard base64 with + / = - and a bad encode is a silent 400 on
 * every send, including the morning-brief SMS.
 */
export function b64url(s: string): string {
  return Buffer.from(s).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * a.99: the RFC 822 payload, exported for test. Plain text alone, or -
 * when `html` is given - multipart/alternative with the plain body first
 * (the half a text-only client falls back to) and the HTML half last (the
 * half Gmail actually shows, which is where the Watch digest's pictures
 * live). The boundary is fixed: nothing in either half generates it, so
 * collision is a property of the content, checked here rather than hoped.
 */
export function buildMime(opts: {
  fromEmail: string;
  to: string;
  subject?: string;
  body: string;
  html?: string;
  fromName?: string;
}): string {
  const from = `From: ${opts.fromName ? `"${opts.fromName}" ` : ""}<${opts.fromEmail}>`;
  const common = [from, `To: ${opts.to}`, ...(opts.subject ? [`Subject: ${opts.subject}`] : [])];
  if (!opts.html)
    return [...common, `Content-Type: text/plain; charset=utf-8`].join("\r\n") + `\r\n\r\n${opts.body}`;
  let boundary = "atlas-alt-9f2c1b";
  while (opts.body.includes(boundary) || opts.html.includes(boundary)) boundary += "x";
  return (
    [...common, `MIME-Version: 1.0`, `Content-Type: multipart/alternative; boundary="${boundary}"`].join("\r\n") +
    `\r\n\r\n--${boundary}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${opts.body}` +
    `\r\n--${boundary}\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${opts.html}` +
    `\r\n--${boundary}--\r\n`
  );
}

/** Send an email (or SMS-gateway message) via the Gmail API as `fromEmail`. */
export async function gmailSend(opts: {
  fromEmail: string;
  to: string;
  subject?: string;
  body: string;
  html?: string;
  fromName?: string;
}): Promise<{ messageId: string; from: string }> {
  const token = await accessTokenFor(opts.fromEmail);
  const raw = b64url(buildMime(opts));
  const res = await fetch(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ raw }),
    }
  );
  if (!res.ok)
    throw new Error(`gmail send failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return { messageId: String(data.id ?? ""), from: opts.fromEmail };
}

// ── Gmail read-side (v0.7): inbox triage via gmail.readonly ─────────

export interface InboxMessage {
  id: string;
  threadId: string;
  from: string;
  subject: string;
  snippet: string;
  date: string; // RFC 2822 as Gmail reports it
  important: boolean;
  account: string;
}

/** Recent unread inbox mail for one connected account (metadata only). */
export async function gmailUnread(
  email: string,
  max = 12
): Promise<InboxMessage[]> {
  const token = await accessTokenFor(email);
  const q = encodeURIComponent(
    "in:inbox is:unread -category:promotions -category:social newer_than:7d"
  );
  const listRes = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${q}&maxResults=${max}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!listRes.ok)
    throw new Error(`gmail list failed (${listRes.status})`);
  const list = await listRes.json();
  const ids: { id: string; threadId: string }[] = list.messages ?? [];

  const out: InboxMessage[] = [];
  for (const m of ids) {
    const res = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) continue;
    const d = await res.json();
    const header = (name: string) =>
      (d.payload?.headers ?? []).find(
        (h: { name: string; value: string }) =>
          h.name.toLowerCase() === name.toLowerCase()
      )?.value ?? "";
    out.push({
      id: m.id,
      threadId: m.threadId,
      from: header("From"),
      subject: header("Subject") || "(no subject)",
      snippet: String(d.snippet ?? ""),
      date: header("Date"),
      important: (d.labelIds ?? []).includes("IMPORTANT"),
      account: email,
    });
  }
  return out;
}

export interface InboxDigest {
  account: string;
  label: string;
  unread: InboxMessage[];
  error?: string;
}

/** Unread digest across every connected account. Never throws. */
export async function inboxDigestAll(maxPer = 12): Promise<InboxDigest[]> {
  if (!googleConfigured()) return [];
  const accts = await connectedAccounts();
  const out: InboxDigest[] = [];
  for (const a of accts) {
    try {
      out.push({
        account: a.email,
        label: a.label,
        unread: await gmailUnread(a.email, maxPer),
      });
    } catch (err) {
      out.push({
        account: a.email,
        label: a.label,
        unread: [],
        error: err instanceof Error ? err.message : "inbox read failed",
      });
    }
  }
  return out;
}

/** Is this Gmail address connected via OAuth (and thus able to send)? */
export async function gmailConnected(email: string): Promise<boolean> {
  if (!googleConfigured()) return false;
  const [acct] = await db
    .select({ id: googleAccounts.id, status: googleAccounts.status })
    .from(googleAccounts)
    .where(eq(googleAccounts.email, email.toLowerCase()))
    .limit(1);
  return Boolean(acct && acct.status === "connected");
}
