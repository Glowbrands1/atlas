import nodemailer from "nodemailer";
import { OWNER_NAME } from "./owner";
import { db, channels, outbox } from "@/db";
import { eq, sql } from "drizzle-orm";
import { gmailConnected, gmailSend } from "./google";
import { PERSONAL_EMAIL, WORK_EMAIL } from "./accounts";

/**
 * ATLAS's messaging layer — Phase 5/6.
 *
 * Transports:
 * - gmail-personal → the Owner's personal address (see lib/accounts.ts)
 * - gmail-work     → the Owner's work address (see lib/accounts.ts)
 * - sms-gateway    → email→text via the carrier's gateway (sent from personal Gmail)
 *
 * Delivery path (phase 6): Gmail API via the account's OAuth connection when
 * one exists (Settings → Google accounts) — no app passwords needed. Falls
 * back to Gmail SMTP with GMAIL_*_PASS app passwords if OAuth isn't connected.
 *
 * Standing rule, enforced in code: messages to THE OWNER THEMSELVES (their own emails,
 * their own phone) may send immediately. Messages to ANYONE ELSE always wait
 * in the outbox as `pending` until the Owner approves them on /messages.
 */

const PERSONAL_USER = process.env.GMAIL_PERSONAL_USER ?? PERSONAL_EMAIL;
/** a.99: exported so the Watch digest can address the Owner without re-deriving them. */
export const OWNER_EMAIL = PERSONAL_USER;
const WORK_USER = process.env.GMAIL_WORK_USER ?? WORK_EMAIL;
export const OWNER_SMS_GATEWAY =
  process.env.OWNER_SMS_GATEWAY ?? "5555550100@carrier-gateway.example";

/** Addresses that count as "the Owner themselves" — auto-send allowed. */
const SELF_ADDRESSES = new Set(
  [PERSONAL_USER, WORK_USER, OWNER_SMS_GATEWAY, "5555550100"].map((a) =>
    a.toLowerCase()
  )
);

export function isSelfRecipient(addr: string): boolean {
  const a = addr.trim().toLowerCase();
  return SELF_ADDRESSES.has(a) || a.replace(/\D/g, "") === "5555550100";
}

/** a.100: the outbox's lazy `html` column (same pattern as transcript.ts's
 *  columns on conversations - schema.ts stays the 14 tables it declares). */
let htmlColumnReady: Promise<boolean> | null = null;
function ensureHtmlColumn(): Promise<boolean> {
  if (!htmlColumnReady) {
    htmlColumnReady = (async () => {
      try {
        await db.execute(sql`ALTER TABLE outbox ADD COLUMN IF NOT EXISTS html text`);
        return true;
      } catch (err) {
        console.error("messaging: html column bootstrap failed", err);
        htmlColumnReady = null;
        return false;
      }
    })();
  }
  return htmlColumnReady;
}

function transportUser(transport: string): string {
  return transport === "gmail-work" ? WORK_USER : PERSONAL_USER;
}

/** Synchronous check: app-password fallback configured? */
function smtpReady(transport: string): boolean {
  if (transport === "gmail-personal" || transport === "sms-gateway")
    return Boolean(process.env.GMAIL_PERSONAL_PASS);
  if (transport === "gmail-work") return Boolean(process.env.GMAIL_WORK_PASS);
  return false;
}

/** Can this transport actually deliver right now (OAuth or app password)? */
export async function transportReadyAsync(transport: string): Promise<boolean> {
  if (smtpReady(transport)) return true;
  try {
    return await gmailConnected(
      transportUser(transport === "sms-gateway" ? "gmail-personal" : transport)
    );
  } catch {
    return false;
  }
}

function smtpFor(transport: string) {
  const viaWork = transport === "gmail-work";
  const user = viaWork ? WORK_USER : PERSONAL_USER;
  const pass = viaWork
    ? process.env.GMAIL_WORK_PASS
    : process.env.GMAIL_PERSONAL_PASS;
  if (!pass) throw new Error(`no app password configured for ${transport}`);
  return {
    user,
    transporter: nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user, pass },
    }),
  };
}

/** Low-level send. SMS = plain-text email to the carrier gateway.
 *  a.99: `html`, when given, rides alongside the plain body as the
 *  multipart/alternative half (the Watch digest is pictures; a text-only
 *  digest fails its own acceptance line). Never sent to the SMS gateway. */
async function sendRaw(opts: {
  transport: string; // gmail-personal | gmail-work | sms-gateway
  to: string;
  subject?: string;
  body: string;
  html?: string;
}): Promise<{ messageId: string; from: string }> {
  const isSms = opts.transport === "sms-gateway";
  const mailTransport = isSms ? "gmail-personal" : opts.transport;
  const user = transportUser(mailTransport);

  // Preferred path: Gmail API via OAuth connection.
  if (await gmailConnected(user)) {
    return gmailSend({
      fromEmail: user,
      to: opts.to,
      subject: isSms ? undefined : opts.subject || "(no subject)",
      body: isSms ? opts.body.slice(0, 1500) : opts.body,
      html: isSms ? undefined : opts.html,
      fromName: isSms ? undefined : `${OWNER_NAME} (via ATLAS)`,
    });
  }

  // Fallback: SMTP with app password.
  const { user: smtpUser, transporter } = smtpFor(mailTransport);
  const info = await transporter.sendMail({
    from: isSms ? smtpUser : `"${OWNER_NAME} (via ATLAS)" <${smtpUser}>`,
    to: opts.to,
    subject: isSms ? undefined : opts.subject || "(no subject)",
    text: isSms ? opts.body.slice(0, 1500) : opts.body,
    ...(isSms || !opts.html ? {} : { html: opts.html }),
  });
  return { messageId: info.messageId, from: smtpUser };
}

export interface QueueResult {
  id: number;
  status: string; // sent | pending | failed | queued (approved but creds missing)
  note: string;
}

/**
 * Queue a message. Self-recipients send immediately when credentials exist;
 * everyone else waits for the Owner's approval on /messages.
 */
export async function queueMessage(opts: {
  transport: string;
  to: string;
  subject?: string;
  body: string;
  /** a.99: optional HTML half. a.100: persisted on the row (lazy `html`
   *  column) - the first live digest queued for missing creds, and the
   *  drain would have sent the Owner a picture digest with no pictures. */
  html?: string;
  source?: string; // atlas | owner | pulse | watch
  /** the Owner composed/approved it themselves — skip the approval gate. */
  preApproved?: boolean;
}): Promise<QueueResult> {
  const self = isSelfRecipient(opts.to) || opts.preApproved === true;
  const [chan] = await db
    .select({ id: channels.id })
    .from(channels)
    .where(eq(channels.address, opts.to.trim().toLowerCase()))
    .limit(1);

  const [row] = await db
    .insert(outbox)
    .values({
      channelId: chan?.id ?? null,
      toAddress: opts.to.trim(),
      subject: opts.subject ?? "",
      body: opts.body,
      status: self ? "approved" : "pending",
      source: opts.source ?? "atlas",
      approvedAt: self ? new Date() : null,
    })
    .returning({ id: outbox.id });

  if (opts.html && (await ensureHtmlColumn()))
    await db
      .execute(sql`UPDATE outbox SET html = ${opts.html} WHERE id = ${row.id}`)
      .catch((err) => console.error("messaging: html persist failed", err));

  if (!self) {
    return {
      id: row.id,
      status: "pending",
      note: "waiting for the Owner's approval on the Messages page (recipient is not the Owner)",
    };
  }
  if (!(await transportReadyAsync(opts.transport))) {
    return {
      id: row.id,
      status: "queued",
      note: "approved, but no sending credentials yet — connect the Google account in Settings (or add an app password) and it will send on the next pulse",
    };
  }
  return deliverOutboxRow(row.id, opts.transport, opts.html);
}

/** Send one approved outbox row and record the outcome. */
export async function deliverOutboxRow(
  id: number,
  transportHint?: string,
  html?: string
): Promise<QueueResult> {
  const [row] = await db.select().from(outbox).where(eq(outbox.id, id)).limit(1);
  if (!row) return { id, status: "failed", note: "outbox row not found" };
  if (row.status === "sent")
    return { id, status: "sent", note: "already sent" };

  // a.100: a drain (no html argument) picks the stored half back up.
  if (html === undefined && (await ensureHtmlColumn())) {
    const stored = (await db
      .execute(sql`SELECT html FROM outbox WHERE id = ${id}`)
      .catch(() => [])) as unknown as { html: string | null }[];
    html = stored[0]?.html ?? undefined;
  }

  const transport = transportHint ?? (await inferTransport(row.toAddress));
  try {
    await sendRaw({
      transport,
      to: row.toAddress,
      subject: row.subject,
      body: row.body,
      html,
    });
    await db
      .update(outbox)
      .set({ status: "sent", sentAt: new Date(), error: null })
      .where(eq(outbox.id, id));
    return { id, status: "sent", note: `delivered via ${transport}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "send failed";
    await db
      .update(outbox)
      .set({ status: "failed", error: msg.slice(0, 500) })
      .where(eq(outbox.id, id));
    return { id, status: "failed", note: msg.slice(0, 200) };
  }
}

async function inferTransport(to: string): Promise<string> {
  const a = to.trim().toLowerCase();
  if (a.includes("carrier-gateway.example") || a.replace(/\D/g, "") === "5555550100")
    return "sms-gateway";
  const [chan] = await db
    .select({ transport: channels.transport })
    .from(channels)
    .where(eq(channels.address, a))
    .limit(1);
  if (chan) return chan.transport;
  // default outbound account for third parties: personal gmail
  return "gmail-personal";
}

/** Convenience: text the Owner's phone. Used by the pulse for the morning brief. */
export async function textOwner(body: string, source = "pulse"): Promise<QueueResult> {
  return queueMessage({
    transport: "sms-gateway",
    to: OWNER_SMS_GATEWAY,
    body,
    source,
  });
}

/** Channel status for UI (includes the OAuth path). */
export async function channelHealthAsync(
  transport: string
): Promise<"live" | "awaiting-creds"> {
  return (await transportReadyAsync(transport)) ? "live" : "awaiting-creds";
}

/**
 * Auto-drain: deliver approved-but-unsent outbox rows (creds may have
 * arrived after approval). Called from the pulse. Never throws.
 */
export async function drainApprovedOutbox(): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  try {
    const rows = await db
      .select({ id: outbox.id })
      .from(outbox)
      .where(eq(outbox.status, "approved"))
      .limit(25);
    for (const r of rows) {
      const res = await deliverOutboxRow(r.id);
      if (res.status === "sent") out.sent++;
      else out.failed++;
    }
  } catch (err) {
    console.error("outbox drain failed", err);
  }
  return out;
}
