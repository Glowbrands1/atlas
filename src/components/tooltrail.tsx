"use client";

import { useState } from "react";
import { cn } from "./ui";
import { describeToolCall, type ToolCall } from "@/lib/toolcalls";

/**
 * a.86 - "show her hands". One collapsed line under a reply that used
 * tools ("Checked the inbox · Added to calendar “Dentist”"), expandable to
 * each call's input and a gist of its result. A failed call is named as
 * such. Keyboard: it is a real <button> with aria-expanded.
 */
export default function ToolTrail({ tools }: { tools: ToolCall[] }) {
  const [open, setOpen] = useState(false);
  if (!tools.length) return null;
  const failed = tools.some((t) => !t.ok);
  const summary = tools.map(describeToolCall).join(" · ");
  return (
    <div className="mt-2 border-t border-white/[0.06] pt-2">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={cn(
          "flex w-full items-start gap-2 text-left text-[11px] leading-relaxed transition",
          failed ? "text-amber-300/90 hover:text-amber-200" : "text-zinc-500 hover:text-zinc-300"
        )}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={cn("mt-0.5 h-3.5 w-3.5 shrink-0 transition-transform", open && "rotate-90")}
          aria-hidden="true"
        >
          <path d="M9 6l6 6-6 6" />
        </svg>
        <span className="min-w-0 flex-1">
          <span className="sr-only">{tools.length === 1 ? "1 tool call. " : tools.length + " tool calls. "}</span>
          {summary}
        </span>
      </button>
      {open && (
        <ol className="mt-2 space-y-2">
          {tools.map((t, i) => (
            <li key={i} className="rounded-lg border border-white/[0.06] bg-black/30 p-2.5 text-[11px]">
              <p className={cn("font-medium", t.ok ? "text-zinc-300" : "text-amber-300")}>
                {describeToolCall(t)}
                <span className="ml-2 font-mono font-normal text-zinc-500">
                  {t.name} · {t.ms < 1000 ? t.ms + " ms" : (t.ms / 1000).toFixed(1) + " s"}
                </span>
              </p>
              {Object.keys(t.input).length > 0 && (
                <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-zinc-400">
                  {JSON.stringify(t.input, null, 1)}
                </pre>
              )}
              <p className="mt-1.5 text-[10px] uppercase tracking-[0.12em] text-zinc-500">Came back</p>
              <pre className="mt-0.5 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-zinc-400">
                {t.result || "(nothing)"}
              </pre>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
