"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Card,
  EmptyState,
  PageHeader,
  SectionLabel,
  StatusPill,
  btnGhost,
  btnPrimary,
  cn,
  inputBase,
  timeAgo,
  getJSON,
  sendJSON,
} from "@/components/ui";
import { IconFolder, IconPlus, IconX } from "@/components/icons";
import ProjHealth from "@/components/projhealth";

interface Project {
  id: number;
  name: string;
  status: string;
  summary: string;
  details: string;
  updatedAt: string;
}

interface Entry {
  id: number;
  projectId: number;
  kind: string;
  content: string;
  createdAt: string;
}

const KIND_TONES: Record<string, "green" | "sky" | "amber" | "zinc"> = {
  decision: "amber",
  update: "sky",
  task: "green",
  note: "zinc",
};

const STATUS_TONES: Record<string, "green" | "sky" | "amber" | "zinc"> = {
  active: "green",
  paused: "amber",
  completed: "sky",
  archived: "zinc",
};

export default function ProjectsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const [nName, setNName] = useState("");
  const [nSummary, setNSummary] = useState("");
  const [nDetails, setNDetails] = useState("");
  const [err, setErr] = useState("");

  const [entryText, setEntryText] = useState("");
  const [entryKind, setEntryKind] = useState("note");

  const load = useCallback(() => {
    getJSON<{ projects: Project[]; entries: Entry[] }>("/api/projects")
      .then((d) => {
        setProjects(d.projects);
        setEntries(d.entries);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  useEffect(load, [load]);

  async function createProject() {
    setErr("");
    const res = await sendJSON("/api/projects", { name: nName, summary: nSummary, details: nDetails }).catch(() => null);
    if (res?.ok) {
      setNName("");
      setNSummary("");
      setNDetails("");
      setShowNew(false);
      load();
    } else {
      const d = await res?.json().catch(() => null);
      setErr(d?.error ?? "Couldn't create the project.");
    }
  }

  async function addEntry(projectId: number) {
    if (!entryText.trim()) return;
    const res = await sendJSON("/api/projects/entries", { projectId, kind: entryKind, content: entryText.trim() }).catch(() => null);
    if (res?.ok) {
      setEntryText("");
      load();
    }
  }

  async function setStatus(id: number, status: string) {
    await sendJSON("/api/projects", { id, status }, "PATCH").catch(() => {});
    load();
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <PageHeader
          title="Projects"
          sub="ATLAS is historian, project manager, and devil's advocate here."
          actions={
            <button className={btnPrimary} onClick={() => setShowNew((v) => !v)}>
              <IconPlus className="h-4 w-4" /> New project
            </button>
          }
        />

        <ProjHealth />

        {showNew && (
          <Card className="animate-in mb-4 p-5">
            <div className="flex items-center justify-between">
              <SectionLabel>New project</SectionLabel>
              <button
                onClick={() => setShowNew(false)}
                className="text-zinc-600 hover:text-zinc-300"
              >
                <IconX className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 flex flex-col gap-2">
              <input
                value={nName}
                onChange={(e) => setNName(e.target.value)}
                placeholder="Name"
                className={inputBase}
                autoFocus
              />
              <input
                value={nSummary}
                onChange={(e) => setNSummary(e.target.value)}
                placeholder="One-line summary"
                className={inputBase}
              />
              <textarea
                value={nDetails}
                onChange={(e) => setNDetails(e.target.value)}
                placeholder="Context ATLAS should know (optional)"
                rows={3}
                className={cn(inputBase, "resize-none")}
              />
              {err && <p className="text-xs text-red-400">{err}</p>}
              <div className="flex gap-2">
                <button
                  className={btnPrimary}
                  onClick={createProject}
                  disabled={!nName.trim()}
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

        {loaded && projects.length === 0 && (
          <Card className="p-6">
            <EmptyState
              icon={<IconFolder className="h-7 w-7" />}
              title="No projects yet"
              sub="Create one here, or just tell ATLAS about it in chat — she'll set it up."
            />
          </Card>
        )}

        <div className="flex flex-col gap-4">
          {projects.map((p, idx) => {
            const pEntries = entries.filter((e) => e.projectId === p.id);
            const isOpen = open === p.id;
            return (
              <Card
                key={p.id}
                hover={!isOpen}
                className={cn("animate-in overflow-hidden", `d${Math.min(idx + 1, 6)}`)}
              >
                <button
                  className="w-full p-5 text-left"
                  onClick={() => setOpen(isOpen ? null : p.id)}
                >
                  <div className="flex flex-wrap items-center gap-3">
                    <h2 className="text-lg font-medium text-zinc-100">{p.name}</h2>
                    <StatusPill tone={STATUS_TONES[p.status] ?? "zinc"}>
                      {p.status}
                    </StatusPill>
                    <span className="ml-auto text-xs text-zinc-600">
                      {pEntries.length} entries · updated {timeAgo(p.updatedAt)}
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-zinc-400">
                    {p.summary || "No summary yet."}
                  </p>
                </button>

                {isOpen && (
                  <div className="border-t border-white/[0.06] p-5">
                    {p.details && (
                      <p className="mb-4 whitespace-pre-wrap text-sm leading-relaxed text-zinc-500">
                        {p.details}
                      </p>
                    )}

                    <div className="mb-4 flex flex-wrap items-center gap-2">
                      <span className="text-xs text-zinc-600">Status:</span>
                      {["active", "paused", "completed", "archived"].map((s) => (
                        <button
                          key={s}
                          onClick={() => setStatus(p.id, s)}
                          className={cn(
                            "rounded-full border px-2.5 py-0.5 text-[11px] transition",
                            p.status === s
                              ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-300"
                              : "border-zinc-800 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300"
                          )}
                        >
                          {s}
                        </button>
                      ))}
                    </div>

                    <div className="flex gap-2">
                      <select
                        value={entryKind}
                        onChange={(e) => setEntryKind(e.target.value)}
                        className={cn(inputBase, "w-28 shrink-0")}
                      >
                        <option value="note">Note</option>
                        <option value="update">Update</option>
                        <option value="decision">Decision</option>
                        <option value="task">Task</option>
                      </select>
                      <input
                        value={entryText}
                        onChange={(e) => setEntryText(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && addEntry(p.id)}
                        placeholder={`Add a ${entryKind} to ${p.name}…`}
                        className={cn(inputBase, "flex-1")}
                      />
                      <button
                        className={btnPrimary}
                        onClick={() => addEntry(p.id)}
                        disabled={!entryText.trim()}
                      >
                        Add
                      </button>
                    </div>

                    <ul className="mt-4 space-y-2.5">
                      {pEntries.map((e) => (
                        <li key={e.id} className="flex items-start gap-3">
                          <StatusPill tone={KIND_TONES[e.kind] ?? "zinc"}>
                            {e.kind}
                          </StatusPill>
                          <div className="min-w-0 flex-1">
                            <p className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-300">
                              {e.content}
                            </p>
                            <p className="mt-0.5 text-[11px] text-zinc-600">
                              {timeAgo(e.createdAt)}
                            </p>
                          </div>
                        </li>
                      ))}
                      {pEntries.length === 0 && (
                        <p className="py-2 text-xs text-zinc-600">
                          No entries yet — notes, updates, and decisions land here.
                        </p>
                      )}
                    </ul>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      </div>
    </div>
  );
}
