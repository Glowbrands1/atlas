"use client";

import { useCallback, useEffect, useState } from "react";
import SubNav from "@/components/subnav";
import {
  Card,
  EmptyState,
  PageHeader,
  SectionLabel,
  btnGhost,
  btnPrimary,
  cn,
  inputBase,
  timeAgo,
  getJSON,
  sendJSON,
} from "@/components/ui";
import { IconPlus, IconPulse, IconTrash, IconX } from "@/components/icons";

interface Prompt {
  id: number;
  name: string;
  prompt: string;
  cadence: string;
  enabled: boolean;
  lastRunAt: string | null;
}

export default function AutomationsPage() {
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [showNew, setShowNew] = useState(false);

  const [nName, setNName] = useState("");
  const [nCadence, setNCadence] = useState("daily");
  const [nPrompt, setNPrompt] = useState("");

  const load = useCallback(() => {
    getJSON<{ prompts: Prompt[] }>("/api/prompts")
      .then((d) => {
        setPrompts(d.prompts);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  useEffect(load, [load]);

  async function create() {
    if (!nName.trim() || !nPrompt.trim()) return;
    const res = await sendJSON("/api/prompts", { name: nName.trim(), cadence: nCadence, prompt: nPrompt.trim() }).catch(() => null);
    if (res?.ok) {
      setNName("");
      setNPrompt("");
      setShowNew(false);
      load();
    }
  }

  async function toggle(p: Prompt) {
    await sendJSON("/api/prompts", { id: p.id, enabled: !p.enabled }, "PATCH").catch(() => {});
    load();
  }

  async function remove(id: number) {
    await fetch(`/api/prompts?id=${id}`, { method: "DELETE" }).catch(() => {});
    load();
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <SubNav />
        <PageHeader
          title="Automations"
          sub="Standing tasks ATLAS runs on her own — the pulse fires daily around 6:00 AM Central."
          actions={
            <button className={btnPrimary} onClick={() => setShowNew((v) => !v)}>
              <IconPlus className="h-4 w-4" /> New automation
            </button>
          }
        />

        {showNew && (
          <Card className="animate-in mb-4 p-5">
            <div className="flex items-center justify-between">
              <SectionLabel>New automation</SectionLabel>
              <button
                onClick={() => setShowNew(false)}
                className="text-zinc-600 hover:text-zinc-300"
              >
                <IconX className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 flex flex-col gap-2">
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  value={nName}
                  onChange={(e) => setNName(e.target.value)}
                  placeholder='Name (e.g. "Morning brief")'
                  className={cn(inputBase, "flex-1")}
                  autoFocus
                />
                <select
                  value={nCadence}
                  onChange={(e) => setNCadence(e.target.value)}
                  className={cn(inputBase, "sm:w-36")}
                >
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </div>
              <textarea
                value={nPrompt}
                onChange={(e) => setNPrompt(e.target.value)}
                placeholder="What should ATLAS do on each run? Write it like an instruction to her."
                rows={4}
                className={cn(inputBase, "resize-none")}
              />
              <div className="flex gap-2">
                <button
                  className={btnPrimary}
                  onClick={create}
                  disabled={!nName.trim() || !nPrompt.trim()}
                >
                  Create
                </button>
                <button className={btnGhost} onClick={() => setShowNew(false)}>
                  Cancel
                </button>
              </div>
            </div>
          </Card>
        )}

        {loaded && prompts.length === 0 && (
          <Card className="p-6">
            <EmptyState
              icon={<IconPulse className="h-7 w-7" />}
              title="No automations yet"
              sub='Try a daily "Morning brief" — ATLAS will have it waiting when you wake up. You can also just ask her in chat.'
            />
          </Card>
        )}

        <div className="flex flex-col gap-3">
          {prompts.map((p, i) => (
            <Card
              key={p.id}
              className={cn("animate-in group p-5", `d${Math.min(i + 1, 6)}`)}
            >
              <div className="flex items-start gap-4">
                <button
                  onClick={() => toggle(p)}
                  role="switch"
                  aria-checked={p.enabled}
                  className={cn(
                    "relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors",
                    p.enabled ? "bg-emerald-400" : "bg-zinc-700"
                  )}
                >
                  <span
                    className={cn(
                      "absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all",
                      p.enabled ? "left-[22px]" : "left-0.5"
                    )}
                  />
                </button>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p
                      className={cn(
                        "font-medium",
                        p.enabled ? "text-zinc-100" : "text-zinc-500"
                      )}
                    >
                      {p.name}
                    </p>
                    <span className="rounded-full bg-white/[0.05] px-2 py-0.5 text-[11px] text-zinc-500">
                      {p.cadence}
                    </span>
                    <span className="ml-auto text-[11px] text-zinc-600">
                      last ran {timeAgo(p.lastRunAt)}
                    </span>
                    <button
                      onClick={() => remove(p.id)}
                      className="p-1 text-zinc-700 opacity-0 transition group-hover:opacity-100 hover:text-red-400"
                      aria-label="Delete automation"
                    >
                      <IconTrash className="h-4 w-4" />
                    </button>
                  </div>
                  <p className="mt-1.5 line-clamp-3 text-sm leading-relaxed text-zinc-500">
                    {p.prompt}
                  </p>
                </div>
              </div>
            </Card>
          ))}
        </div>

        <p className="mt-6 text-center text-[11px] leading-relaxed text-zinc-700">
          Each run lands as a ⏰ conversation in chat history — the latest one also
          shows on Today.
        </p>
      </div>
    </div>
  );
}
