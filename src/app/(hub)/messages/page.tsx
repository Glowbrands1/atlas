"use client";

import { useCallback, useEffect, useState } from "react";
import SubNav from "@/components/subnav";
import {
  Card,
  EmptyState,
  PageHeader,
  SectionLabel,
  StatusPill,
  btnPrimary,
  cn,
  inputBase,
  timeAgo,
  getJSON,
  sendJSON,
} from "@/components/ui";
import {
  IconCheck,
  IconInbox,
  IconMail,
  IconPhone,
  IconSend,
  IconX,
} from "@/components/icons";

/**
 * Messages — ATLAS's outbound channels (Phase 5, live).
 * Channels show credential status; the outbox is the approval gate:
 * anything ATLAS writes to a third party waits here until the Owner approves.
 */

interface Channel {
  id: number;
  kind: string; // email | sms
  label: string;
  address: string;
  transport: string;
  health: "live" | "awaiting-creds";
}
interface OutboxItem {
  id: number;
  toAddress: string;
  subject: string;
  body: string;
  status: string; // pending | approved | sent | failed | canceled
  error: string | null;
  source: string;
  sentAt: string | null;
  createdAt: string;
}
interface InboxMsg {
  from: string;
  subject: string;
  snippet: string;
  date: string;
  important: boolean;
}
interface InboxAccount {
  account: string;
  label: string;
  unread: InboxMsg[];
  error?: string;
}

const STATUS_TONE: Record<string, "green" | "amber" | "zinc" | "sky"> = {
  sent: "green",
  pending: "amber",
  approved: "sky",
  failed: "amber",
  canceled: "zinc",
};

export default function MessagesPage() {
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [items, setItems] = useState<OutboxItem[] | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [compose, setCompose] = useState(false);
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [inbox, setInbox] = useState<InboxAccount[] | null>(null);
  const [inboxBusy, setInboxBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(() => {
    getJSON<{ channels: Channel[] }>("/api/channels")
      .then((d) => setChannels(d.channels))
      .catch(() => setChannels([]));
    getJSON<{ items: OutboxItem[] }>("/api/outbox")
      .then((d) => setItems(d.items))
      .catch(() => setItems([]));
  }, []);
  useEffect(load, [load]);

  const loadInbox = useCallback(() => {
    return getJSON<{ accounts: InboxAccount[] }>("/api/inbox")
      .then((d) => setInbox(d.accounts))
      .catch(() => setInbox([]));
  }, []);
  useEffect(() => {
    loadInbox();
  }, [loadInbox]);

  function refreshInbox() {
    setInboxBusy(true);
    loadInbox().finally(() => setInboxBusy(false));
  }

  async function act(id: number, action: "approve" | "cancel" | "retry") {
    setBusy(id);
    try {
      // Check the result: a dropped approve/cancel/retry must not look like it
      // worked — this is the outbox gate, where a silent failure is worst.
      const res = await sendJSON(`/api/outbox/${id}`, { action }, "PATCH").catch(() => null);
      if (!res || !res.ok) {
        setActionError("That didn't go through — nothing changed. Try again.");
        return;
      }
      setActionError(null);
      load();
    } finally {
      setBusy(null);
    }
  }

  async function send() {
    if (!to.trim() || !body.trim() || sending) return;
    setSending(true);
    try {
      const res = await sendJSON("/api/outbox", { to: to.trim(), subject, body }).catch(() => null);
      if (!res || !res.ok) {
        setActionError("Couldn't queue that message — try again.");
        return;
      }
      setActionError(null);
      setTo("");
      setSubject("");
      setBody("");
      setCompose(false);
      load();
    } finally {
      setSending(false);
    }
  }

  const pending = items?.filter((i) => i.status === "pending") ?? [];
  const rest = items?.filter((i) => i.status !== "pending") ?? [];

  return (
    <div className="h-full overflow-y-auto">
      {actionError && (
        <div
          role="alert"
          className="fixed bottom-24 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-lg bg-rose-600 px-4 py-2 text-sm text-white shadow-lg"
        >
          {actionError}
          <button
            onClick={() => setActionError(null)}
            className="opacity-80 hover:opacity-100"
            aria-label="Dismiss"
          >
            ✕
          </button>
        </div>
      )}
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <SubNav group="today" />
        <PageHeader
          title="Messages"
          sub="ATLAS's channels to you and the world — everything outbound to others waits for your OK."
          actions={
            <button onClick={() => setCompose((c) => !c)} className={btnPrimary}>
              <IconSend className="h-4 w-4" /> Compose
            </button>
          }
        />

        {/* ── Channels ── */}
        <div className="grid gap-3 sm:grid-cols-3">
          {channels === null ? (
            [...Array(3)].map((_, i) => (
              <div key={i} className="shimmer h-24 rounded-2xl" />
            ))
          ) : (
            channels.map((c, i) => (
              <Card
                key={c.id}
                hover
                className={cn("card-accent animate-in p-4", i === 1 && "d1", i === 2 && "d2")}
              >
                <div className="flex items-center justify-between">
                  <div
                    className={cn(
                      "flex h-9 w-9 items-center justify-center rounded-xl",
                      c.kind === "sms" ? "bg-rose-500/10" : "bg-emerald-500/10"
                    )}
                  >
                    {c.kind === "sms" ? (
                      <IconPhone className="h-4 w-4 text-rose-400" />
                    ) : (
                      <IconMail className="h-4 w-4 text-emerald-400" />
                    )}
                  </div>
                  <StatusPill tone={c.health === "live" ? "green" : "amber"}>
                    {c.health === "live" ? "live" : "needs app password"}
                  </StatusPill>
                </div>
                <p className="mt-3 text-sm font-medium text-zinc-200">{c.label}</p>
                <p className="mt-0.5 truncate text-[11px] text-zinc-600">{c.address}</p>
              </Card>
            ))
          )}
        </div>

        {/* ── Compose ── */}
        {compose && (
          <Card className="pop-in mt-4 p-4">
            <SectionLabel>New message — sends as you</SectionLabel>
            <div className="mt-3 flex flex-col gap-2">
              <input
                value={to}
                onChange={(e) => setTo(e.target.value)}
                placeholder="To — email address, or your phone gateway for a text"
                className={inputBase}
              />
              <input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Subject (emails only)"
                className={inputBase}
              />
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Message…"
                rows={4}
                className={cn(inputBase, "resize-y")}
              />
              <div className="flex justify-end">
                <button onClick={send} disabled={sending} className={btnPrimary}>
                  <IconSend className="h-4 w-4" />
                  {sending ? "Sending…" : "Send now"}
                </button>
              </div>
            </div>
          </Card>
        )}

        {/* ── Inbox triage ── */}
        <div className="mt-6">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <SectionLabel>Inbox — unread</SectionLabel>
              {inbox !== null && (
                <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                  {inbox.reduce((n, a) => n + a.unread.length, 0)}
                </span>
              )}
            </div>
            <button
              onClick={refreshInbox}
              disabled={inboxBusy}
              className="text-[11px] text-zinc-500 transition hover:text-sky-300 disabled:opacity-50"
            >
              {inboxBusy ? "Checking…" : "Refresh"}
            </button>
          </div>
          {inbox === null ? (
            <div className="shimmer h-20 rounded-2xl" />
          ) : inbox.length === 0 ? (
            <Card className="p-4 text-xs text-zinc-500">
              Connect your Google accounts in Settings to see unread email here.
            </Card>
          ) : inbox.every((a) => a.unread.length === 0 && !a.error) ? (
            <Card className="p-4 text-xs text-zinc-500">
              Inbox zero — nothing unread in either account.
            </Card>
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              {inbox.map((a) => (
                <Card key={a.account} className="animate-in p-4">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-medium capitalize text-zinc-300">
                      {a.label || a.account}
                    </p>
                    <span className="text-[10px] text-zinc-600">{a.account}</span>
                  </div>
                  {a.error ? (
                    <p className="mt-2 text-xs text-amber-400/80">{a.error}</p>
                  ) : a.unread.length === 0 ? (
                    <p className="mt-2 text-xs text-zinc-600">Nothing unread.</p>
                  ) : (
                    <ul className="mt-2 space-y-2">
                      {a.unread.map((m, i) => (
                        <li key={i} className="border-l-2 border-white/[0.06] pl-2.5">
                          <p className="truncate text-[13px] text-zinc-200">
                            {m.important && (
                              <span className="mr-1.5 rounded bg-amber-500/15 px-1 py-px text-[9px] font-semibold uppercase text-amber-300">
                                !
                              </span>
                            )}
                            {m.subject}
                          </p>
                          <p className="truncate text-[11px] text-zinc-500">
                            {m.from.replace(/<.*>/, "").trim() || m.from}
                            {m.snippet && (
                              <span className="text-zinc-600"> — {m.snippet}</span>
                            )}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              ))}
            </div>
          )}
        </div>

        {/* ── Waiting on you ── */}
        {pending.length > 0 && (
          <div className="mt-6">
            <div className="mb-2 flex items-center gap-2">
              <SectionLabel>Waiting on you</SectionLabel>
              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                {pending.length}
              </span>
            </div>
            <div className="flex flex-col gap-2">
              {pending.map((m) => (
                <Card key={m.id} className="animate-in border-amber-500/20 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm text-zinc-200">
                        To: <span className="text-zinc-400">{m.toAddress}</span>
                        {m.subject && (
                          <span className="text-zinc-500"> · {m.subject}</span>
                        )}
                      </p>
                      <p className="mt-1.5 whitespace-pre-wrap text-[13px] leading-relaxed text-zinc-400">
                        {m.body}
                      </p>
                      <p className="mt-1.5 text-[10px] text-zinc-600">
                        drafted by {m.source} · {timeAgo(m.createdAt)}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1.5">
                      <button
                        onClick={() => act(m.id, "approve")}
                        disabled={busy === m.id}
                        className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-400 text-zinc-950 transition hover:bg-emerald-300 disabled:opacity-40"
                        title="Approve & send"
                      >
                        <IconCheck className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => act(m.id, "cancel")}
                        disabled={busy === m.id}
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-700 text-zinc-400 transition hover:border-zinc-500 hover:text-zinc-200 disabled:opacity-40"
                        title="Cancel"
                      >
                        <IconX className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          </div>
        )}

        {/* ── History ── */}
        <div className="mt-6">
          <div className="mb-2">
            <SectionLabel>History</SectionLabel>
          </div>
          {items === null ? (
            <div className="space-y-2">
              {[...Array(4)].map((_, i) => (
                <div key={i} className="shimmer h-14 rounded-2xl" />
              ))}
            </div>
          ) : rest.length === 0 && pending.length === 0 ? (
            <Card className="p-6">
              <EmptyState
                icon={<IconInbox className="h-7 w-7" />}
                title="No messages yet"
                sub="Ask ATLAS in chat to text you something, or hit Compose. Messages to anyone else will stop here for your approval first."
              />
            </Card>
          ) : (
            <ul className="flex flex-col gap-2">
              {rest.map((m) => (
                <li key={m.id} className="glass glass-hover rounded-2xl px-4 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <p className="min-w-0 truncate text-sm text-zinc-300">
                      <span className="text-zinc-500">to</span> {m.toAddress}
                      {m.subject && <span className="text-zinc-600"> · {m.subject}</span>}
                    </p>
                    <div className="flex shrink-0 items-center gap-2">
                      {(m.status === "failed" || m.status === "approved") && (
                        <button
                          onClick={() => act(m.id, "retry")}
                          disabled={busy === m.id}
                          className="text-[11px] text-sky-400 hover:text-sky-300"
                        >
                          {m.status === "failed" ? "retry" : "send"}
                        </button>
                      )}
                      <StatusPill tone={STATUS_TONE[m.status] ?? "zinc"}>
                        {m.status}
                      </StatusPill>
                    </div>
                  </div>
                  <p className="mt-1 truncate text-xs text-zinc-500">{m.body}</p>
                  <p className="mt-1 text-[10px] text-zinc-700">
                    {m.status === "sent" && m.sentAt
                      ? `sent ${timeAgo(m.sentAt)}`
                      : timeAgo(m.createdAt)}
                    {m.error && <span className="text-amber-500/80"> · {m.error}</span>}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>

        <p className="mt-6 text-center text-[11px] leading-relaxed text-zinc-700">
          Standing rule, enforced in code: ATLAS can message you freely, but nothing
          goes to anyone else until you approve it here.
        </p>
      </div>
    </div>
  );
}
