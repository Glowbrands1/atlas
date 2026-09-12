"use client";

// The chat. As of a.14 the voice conversation machinery lives in the global
// VoiceDock (src/components/voice.tsx, mounted in Shell) so ATLAS is summonable
// from every tab — this is text chat + voice input into the composer only.
//
// s07: moved out of app/(hub)/page.tsx into a component so it can render in
// two places: the full Chat page, and the "Ask ATLAS" panel the shell opens
// beside any other route. `compact` is the panel: no persistent history rail
// (history opens as a sheet from the composer instead), a smaller greeting,
// no footer line. Every behaviour is identical in both.

import { OWNER_NAME } from "@/lib/owner";
import { useCallback, useEffect, useRef, useState } from "react";
import { Markdown } from "./markdown";
import { cn, Dots, timeAgo, sendJSON } from "./ui";
import {
  IconGhost,
  IconHistory,
  IconMic,
  IconPlus,
  IconSend,
  IconSparkle,
  IconTrash,
  IconX,
} from "./icons";
import ToolTrail from "./tooltrail";
import type { ToolCall } from "@/lib/toolcalls";

interface Msg {
  id?: number;
  role: "user" | "assistant";
  content: string;
  provider?: string;
  /** a.86: what she touched during this reply */
  tools?: ToolCall[];
}

interface Conv {
  id: number;
  title: string;
  updatedAt: string;
  messageCount: number;
}

interface StreamEvent {
  delta?: string;
  done?: {
    conversationId: number;
    reply: { content: string; provider?: string };
    toolCalls?: ToolCall[];
  };
  error?: string;
}

const SUGGESTIONS = [
  "What's on my plate today?",
  "Give me a project update",
  "Remember this: ",
  "Add to my calendar: ",
];

function greeting(): string {
  const h = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Chicago",
      hour: "numeric",
      hour12: false,
    }).format(new Date())
  );
  if (h < 5) return `Burning the midnight oil, ${OWNER_NAME}?`;
  if (h < 12) return `Good morning, ${OWNER_NAME}.`;
  if (h < 17) return `Good afternoon, ${OWNER_NAME}.`;
  return `Good evening, ${OWNER_NAME}.`;
}

export default function AtlasChat({ compact = false }: { compact?: boolean }) {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [conversationId, setConversationId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [convs, setConvs] = useState<Conv[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [loadingConv, setLoadingConv] = useState(false);
  const [temporary, setTemporary] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const bottomRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    // Let the global VoiceDock's auto-update poll know a reply stream is
    // mid-flight so it never reloads out from under one.
    (window as unknown as { __evaChatBusy?: boolean }).__evaChatBusy = busy;
  }, [busy]);

  const loadConvs = useCallback(() => {
    fetch("/api/conversations")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setConvs(d.conversations))
      .catch(() => {});
  }, []);

  useEffect(loadConvs, [loadConvs]);

  // a.86: search results land here as /?c=<conversation>&m=<message>.
  // Read once on mount; the URL is then cleaned so a reload starts fresh.
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const c = Number(sp.get("c"));
    const m = Number(sp.get("m"));
    if (c) {
      void openConversation(c, m || undefined);
      window.history.replaceState(null, "", "/");
    }
    // openConversation is a plain function on the component; this runs once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);

  function autoGrow() {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 160) + "px";
  }

  async function openConversation(id: number, scrollTo?: number) {
    setLoadingConv(true);
    setHistoryOpen(false);
    try {
      const res = await fetch(`/api/conversations/${id}`);
      if (!res.ok) throw new Error();
      const data = await res.json();
      setConversationId(id);
      setMessages(
        data.messages.map((m: Msg & { meta?: { tools?: ToolCall[] } }) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          provider: m.provider ?? undefined,
          tools: Array.isArray(m.meta?.tools) ? m.meta.tools : undefined,
        }))
      );
      if (scrollTo)
        setTimeout(() => {
          const el = document.getElementById("m" + scrollTo);
          if (el) {
            el.scrollIntoView({ block: "center" });
            el.classList.add("ring-1", "ring-emerald-400/50");
          }
        }, 50);
    } catch {
      // leave current view
    } finally {
      setLoadingConv(false);
    }
  }

  function newChat(temp = false) {
    setConversationId(null);
    setMessages([]);
    setHistoryOpen(false);
    setTemporary(temp);
    taRef.current?.focus();
  }

  async function deleteConversation(id: number) {
    setConfirmDelete(null);
    try {
      const res = await fetch(`/api/conversations/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error();
      setConvs((c) => c.filter((x) => x.id !== id));
      if (conversationId === id) newChat();
    } catch {
      loadConvs();
    }
  }

  // ── Voice input: record → /api/transcribe → into the composer ──────
  async function startRecording() {
    if (recorderRef.current) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : MediaRecorder.isTypeSupported("audio/mp4")
          ? "audio/mp4"
          : "";
      const rec = new MediaRecorder(
        stream,
        mime ? { mimeType: mime } : undefined
      );
      chunksRef.current = [];
      rec.ondataavailable = (e) =>
        e.data.size > 0 && chunksRef.current.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, {
          type: rec.mimeType || "audio/webm",
        });
        if (blob.size < 1200) return; // accidental tap
        setTranscribing(true);
        try {
          const buf = await blob.arrayBuffer();
          let bin = "";
          const bytes = new Uint8Array(buf);
          const CHUNK = 0x8000;
          for (let i = 0; i < bytes.length; i += CHUNK)
            bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
          const res = await sendJSON("/api/transcribe", {
            audio: btoa(bin),
            mime: blob.type,
          });
          const data = await res.json();
          if (res.ok && data.text) {
            setInput((v) => (v ? `${v} ${data.text}` : data.text));
            setTimeout(autoGrow, 0);
            taRef.current?.focus();
          }
        } catch {
          // composer left untouched
        } finally {
          setTranscribing(false);
        }
      };
      recorderRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      setRecording(false);
    }
  }

  function stopRecording() {
    recorderRef.current?.stop();
    recorderRef.current = null;
    setRecording(false);
  }

  async function send(text?: string) {
    const body = (text ?? input).trim();
    if (!body) return;
    if (busyRef.current) return;
    setInput("");
    if (taRef.current) taRef.current.style.height = "auto";
    setMessages((m) => [...m, { role: "user", content: body }]);
    setBusy(true);
    busyRef.current = true;
    try {
      await sendStreaming(body);
    } catch (err) {
      if (!(err instanceof Error && err.name === "AbortError")) {
        setMessages((m) => [
          ...m,
          {
            role: "assistant",
            content:
              "Something went wrong reaching my brain. Try again in a moment.",
          },
        ]);
      }
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
  }

  async function sendStreaming(body: string) {
    // Every send streams — the reply renders as it's written instead of
    // a long silent wait that iOS can kill (s13c).
    const ac = new AbortController();
    streamAbortRef.current = ac;
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversationId,
        message: body,
        temporary,
        voice: false,
        stream: true,
      }),
      signal: ac.signal,
    });
    if (!res.ok || !res.body) throw new Error(`status ${res.status}`);
    setMessages((m) => [...m, { role: "assistant", content: "…" }]);
    const setLast = (content: string, provider?: string) =>
      setMessages((m) => {
        const copy = m.slice();
        copy[copy.length - 1] = { role: "assistant", content, provider };
        return copy;
      });
    let acc = "";
    let finalDone: StreamEvent["done"] | null = null;
    try {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let pending = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += dec.decode(value, { stream: true });
        const events = pending.split("\n\n");
        pending = events.pop() ?? "";
        for (const evt of events) {
          const line = evt.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          let obj: StreamEvent;
          try {
            obj = JSON.parse(line.slice(6)) as StreamEvent;
          } catch {
            continue;
          }
          if (typeof obj.delta === "string") {
            acc += obj.delta;
            setLast(`${acc} ▍`);
          } else if (obj.done) {
            finalDone = obj.done;
          } else if (obj.error) {
            throw new Error(obj.error);
          }
        }
      }
      if (!finalDone) throw new Error("stream ended early");
      setConversationId(finalDone.conversationId);
      setLast(finalDone.reply.content, finalDone.reply.provider);
      if (finalDone.toolCalls?.length) {
        const tools = finalDone.toolCalls;
        setMessages((m) => {
          const copy = m.slice();
          copy[copy.length - 1] = { ...copy[copy.length - 1], tools };
          return copy;
        });
      }
      if (!temporary) loadConvs();
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        if (acc) setLast(acc);
      } else {
        setLast(
          acc ||
            "Something went wrong reaching my brain. Try again in a moment."
        );
      }
    } finally {
      if (streamAbortRef.current === ac) streamAbortRef.current = null;
    }
  }

  const historyRail = (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-4 pb-2 pt-4">
        <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-zinc-500">
          Conversations
        </p>
        <button
          onClick={() => setHistoryOpen(false)}
          className={cn("flex h-11 w-11 items-center justify-center rounded-lg text-zinc-500 hover:text-zinc-200", !compact && "xl:hidden")}
          aria-label="Close history"
        >
          <IconX className="h-4 w-4" />
        </button>
      </div>
      <div className="mx-3 mb-2 flex gap-2">
        <button
          onClick={() => newChat(false)}
          className="flex flex-1 items-center gap-2 rounded-xl border border-dashed border-zinc-700/80 px-3 py-2.5 text-sm text-zinc-400 transition hover:border-emerald-600/60 hover:text-emerald-300"
        >
          <IconPlus className="h-4 w-4" /> New conversation
        </button>
        <button
          onClick={() => newChat(true)}
          title="Temporary chat — leaves no history, no memories"
          aria-label="Start a temporary chat — leaves no history and no memories"
          className={cn(
            "flex h-11 w-11 items-center justify-center rounded-xl border border-dashed transition",
            temporary && conversationId === null
              ? "border-violet-500/70 text-violet-300"
              : "border-zinc-700/80 text-zinc-500 hover:border-violet-500/60 hover:text-violet-300"
          )}
        >
          <IconGhost className="h-4 w-4" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-3 pb-4">
        {convs.map((c) => (
          <div
            key={c.id}
            className={cn(
              "group/conv relative mb-1 rounded-xl transition",
              conversationId === c.id
                ? "bg-emerald-500/10"
                : "hover:bg-white/[0.04]"
            )}
          >
            <button
              onClick={() => openConversation(c.id)}
              className="w-full px-3 py-2.5 pr-12 text-left"
            >
              <p
                className={cn(
                  "truncate text-[13px]",
                  conversationId === c.id ? "text-emerald-200" : "text-zinc-300"
                )}
              >
                {c.title}
              </p>
              <p className="mt-0.5 text-[11px] text-zinc-600">
                {c.messageCount} messages · {timeAgo(c.updatedAt)}
              </p>
            </button>
            {confirmDelete === c.id ? (
              <div className="absolute inset-y-0 right-1 flex items-center gap-1">
                <button
                  onClick={() => deleteConversation(c.id)}
                  className="rounded-lg bg-rose-600/90 px-2 py-1 text-[10px] font-medium text-white transition hover:bg-rose-500"
                >
                  Delete
                </button>
                <button
                  onClick={() => setConfirmDelete(null)}
                  className="rounded-lg p-1 text-zinc-500 hover:text-zinc-200"
                  aria-label="Keep conversation"
                >
                  <IconX className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                onClick={() => setConfirmDelete(c.id)}
                className="conv-del absolute right-0.5 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-lg text-zinc-600 opacity-0 transition hover:bg-rose-500/10 hover:text-rose-400 focus:opacity-100 group-hover/conv:opacity-100"
                aria-label={`Delete "${c.title}"`}
              >
                <IconTrash className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        ))}
        {convs.length === 0 && (
          <p className="px-3 py-6 text-center text-xs text-zinc-600">
            No conversations yet.
          </p>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0">
      {/* history rail — persistent on xl, sheet below */}
      <aside className={cn("hidden w-64 shrink-0 border-r border-white/[0.06] bg-zinc-950/40", !compact && "xl:block")}>
        {historyRail}
      </aside>
      {historyOpen && (
        <div className="fixed inset-0 z-50 xl:hidden">
          <div
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            onClick={() => setHistoryOpen(false)}
          />
          <div className="animate-in absolute left-0 top-0 h-full w-72 border-r border-white/[0.08] bg-zinc-950/95 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] backdrop-blur-2xl">
            {historyRail}
          </div>
        </div>
      )}

      {/* chat column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {temporary && (
          <div className="border-b border-violet-500/20 bg-violet-500/[0.07] px-4 py-2 text-center">
            <p className="text-[11px] text-violet-300">
              <IconGhost className="mr-1.5 inline h-3.5 w-3.5" />
              Temporary chat — nothing here is saved to history or memory; it
              self-destructs within a day.
              <button
                onClick={() => newChat(false)}
                className="ml-2 underline decoration-violet-500/50 underline-offset-2 hover:text-violet-200"
              >
                Exit
              </button>
            </p>
          </div>
        )}
        {/* messages */}
        <div className={cn("flex-1 overflow-y-auto px-4 py-6", !compact && "sm:px-6")}>
          <div className="mx-auto flex max-w-3xl flex-col gap-4">
            {loadingConv && (
              <div className="space-y-3">
                <div className="shimmer h-16 w-2/3 rounded-2xl" />
                <div className="shimmer ml-auto h-10 w-1/2 rounded-2xl" />
                <div className="shimmer h-20 w-3/4 rounded-2xl" />
              </div>
            )}
            {!loadingConv && messages.length === 0 && (
              <div className={cn("text-center", compact ? "mt-6" : "mt-[16vh]")}>
                <p
                  className={cn("animate-in-slow chat-greet", compact ? "text-3xl" : "text-4xl sm:text-5xl")}
                >
                  {/* greeting() reads the clock, so the server's render and the
                      client's hydration can compute different text (a stale
                      cached shell, or either side crossing an hour boundary) -
                      which threw React hydration error #418 in the console on
                      every home-page load. The greeting is pinned to Central
                      time, so the server value is already the right one;
                      suppressHydrationWarning is React's sanctioned tool for
                      exactly this - text that legitimately varies with the
                      clock - and keeps that value without the error or a flash. */}
                  <span suppressHydrationWarning>{greeting()}</span>
                </p>
                <p className={cn("animate-in d2 mx-auto mt-4 max-w-md text-sm leading-relaxed text-zinc-500", compact && "hidden")}>
                  I&apos;m connected to my memory, your projects, your calendar,
                  and my own source code. What do you need?
                </p>
                <div className={cn("animate-in d3 mx-auto mt-8 grid max-w-lg gap-2", compact ? "grid-cols-1" : "sm:grid-cols-2")}>
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      onClick={() =>
                        s.endsWith(": ")
                          ? (setInput(s), taRef.current?.focus())
                          : send(s)
                      }
                      className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/60 px-4 py-3 text-left text-[13px] text-zinc-300 transition hover:border-emerald-400/50 hover:text-zinc-100"
                    >
                      <IconSparkle className="h-3.5 w-3.5 shrink-0 text-emerald-400/80" />
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m, i) => (
              <div
                key={i}
                id={m.id ? "m" + m.id : undefined}
                className={cn(
                  "pop-in max-w-[88%] break-words rounded-2xl px-4 py-3 text-[15px] leading-relaxed sm:max-w-[80%] sm:text-sm",
                  m.role === "user"
                    ? "self-end rounded-br-md border border-zinc-700/80 bg-zinc-800/80 text-zinc-100"
                    : "glass self-start"
                )}
              >
                {m.role === "assistant" ? (
                  <>
                    <Markdown text={m.content} />
                    {m.tools && <ToolTrail tools={m.tools} />}
                  </>
                ) : (
                  <span className="whitespace-pre-wrap">{m.content}</span>
                )}
              </div>
            ))}
            {busy && (
              <div className="glass pop-in flex items-center gap-3 self-start rounded-2xl px-4 py-3.5">
                <Dots />
                <span className="text-xs text-zinc-500">ATLAS is working</span>
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        </div>

        {/* composer */}
        <div className="px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 sm:px-6">
          <div className="glass mx-auto flex max-w-3xl items-end gap-2 rounded-2xl p-2 transition focus-within:border-emerald-400/40">
            <button
              onClick={() => setHistoryOpen(true)}
              className={cn("mb-1 ml-1 flex h-11 w-11 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-white/[0.05] hover:text-zinc-200", !compact && "xl:hidden")}
              aria-label="Conversation history"
            >
              <IconHistory className="h-5 w-5" />
            </button>
            <textarea
              ref={taRef}
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                autoGrow();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              rows={1}
              placeholder={
                recording
                  ? "Listening…"
                  : transcribing
                    ? "Transcribing…"
                    : temporary
                      ? "Temporary chat — talk freely…"
                      : "Talk to ATLAS…"
              }
              className="max-h-40 flex-1 resize-none bg-transparent px-2 py-2.5 text-base text-zinc-100 outline-none placeholder:text-zinc-600 lg:text-sm"
            />
            <button
              onClick={() => (recording ? stopRecording() : startRecording())}
              disabled={busy || transcribing}
              className={cn(
                "mb-0.5 flex h-11 w-11 items-center justify-center rounded-xl transition",
                recording
                  ? "animate-pulse bg-rose-600 text-white shadow-[0_0_20px_rgba(244,63,94,0.5)]"
                  : transcribing
                    ? "text-emerald-400"
                    : "text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200"
              )}
              aria-label={recording ? "Stop recording" : "Record a voice message"}
            >
              <IconMic className="h-4.5 w-4.5" />
            </button>
            <button
              onClick={() => send()}
              disabled={busy || !input.trim()}
              className="mb-0.5 mr-0.5 flex h-11 w-11 items-center justify-center rounded-full bg-emerald-400 text-zinc-950 transition hover:bg-emerald-300 disabled:opacity-30 disabled:hover:bg-emerald-400"
              aria-label="Send"
            >
              <IconSend className="h-4.5 w-4.5" />
            </button>
          </div>
          <p className={cn("mt-2.5 hidden text-center text-[10px] text-zinc-600", !compact && "lg:block")}>
            ATLAS v0.9 — self-maintained · voice lives in the Voice tab
          </p>
        </div>
      </div>
    </div>
  );
}
