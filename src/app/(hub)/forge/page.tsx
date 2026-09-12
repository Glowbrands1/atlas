"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import SubNav from "@/components/subnav";
import {
  Card,
  EmptyState,
  PageHeader,
  SectionLabel,
  btnGhost,
  btnPrimary,
  cn,
  sendJSON,
  timeAgo,
} from "@/components/ui";
import { IconArrowUpRight, IconCheck, IconForge, IconRefresh, IconX } from "@/components/icons";

/**
 * a.103 - the Forge view (build queue item 4). ATLAS's weekly proposals for
 * the next skill worth having: each with its evidence (verbatim quotes
 * from the Ledger and the Owner's own messages), the one-paragraph case, and the
 * complete draft SKILL.md - with Approve / Edit / Decline. Approve does
 * everything software can do (writes the .skill to Atlas/skill-forge on the
 * PC, texts the Owner, logs the Ledger entry); the install itself is the Owner's one
 * save click in the Claude app, and nothing pretends otherwise.
 */

interface Evidence {
  quote: string;
  source: string;
  link?: string;
}

interface Proposal {
  id: number;
  kind: "new" | "edit";
  name: string;
  title: string;
  caseText: string;
  evidence: Evidence[];
  draft: string;
  status: "proposed" | "approved" | "declined";
  skillPath: string | null;
  createdAt: string;
  decidedAt: string | null;
}

interface ForgeStatus {
  proposed: number;
  approved: number;
  declined: number;
  lastRunAt: string | null;
  lastRunError: string | null;
  due: boolean;
  helper: boolean;
}

function api<T>(body: Record<string, unknown>): Promise<T> {
  return sendJSON("/api/admin/forge", body).then(async (r) => {
    const j = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw new Error(j.error ?? `${r.status}`);
    return j;
  });
}

function ProposalCard({
  p,
  busy,
  onApprove,
  onDecline,
  onSaveDraft,
  flash,
}: {
  p: Proposal;
  busy: boolean;
  onApprove: (id: number) => void;
  onDecline: (id: number) => void;
  onSaveDraft: (id: number, draft: string) => Promise<boolean>;
  flash: (msg: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(p.draft);
  const open = p.status === "proposed";
  return (
    <Card className="animate-in p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h3 className="text-sm font-semibold text-zinc-100">{p.title}</h3>
          <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
            {p.kind === "new" ? "new skill" : "edit"} · {p.name}
          </span>
        </div>
        <span className="text-[10px] text-zinc-600">
          {p.status === "proposed"
            ? `proposed ${timeAgo(p.createdAt)}`
            : `${p.status} ${p.decidedAt ? timeAgo(p.decidedAt) : ""}`}
        </span>
      </div>

      <p className="mt-2 text-[13px] leading-relaxed text-zinc-300">{p.caseText}</p>

      <div className="mt-3">
        <SectionLabel>Evidence</SectionLabel>
        <ul className="mt-1 space-y-1.5">
          {p.evidence.map((e, i) => (
            <li key={i} className="text-xs leading-relaxed text-zinc-400">
              <span className="text-zinc-300">&ldquo;{e.quote}&rdquo;</span>{" "}
              {e.link ? (
                <a href={e.link} className="inline-flex items-center gap-0.5 text-zinc-500 underline-offset-2 hover:text-zinc-300 hover:underline">
                  {e.source}
                  <IconArrowUpRight className="h-3 w-3" />
                </a>
              ) : (
                <span className="text-zinc-500">{e.source}</span>
              )}
            </li>
          ))}
        </ul>
      </div>

      <details className="mt-3 group">
        <summary className="cursor-pointer select-none text-xs font-medium text-zinc-400 hover:text-zinc-200">
          The draft SKILL.md
        </summary>
        {editing ? (
          <div className="mt-2">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={18}
              spellCheck={false}
              className="w-full rounded-xl border border-white/10 bg-black/30 p-3 font-mono text-[11px] leading-relaxed text-zinc-200 outline-none focus:border-white/25"
              aria-label={`Draft for ${p.name}`}
            />
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                className={btnPrimary}
                disabled={busy}
                onClick={async () => {
                  const ok = await onSaveDraft(p.id, draft);
                  if (ok) setEditing(false);
                }}
              >
                Save draft
              </button>
              <button
                type="button"
                className={btnGhost}
                onClick={() => {
                  setDraft(p.draft);
                  setEditing(false);
                  flash("Edit discarded.");
                }}
              >
                Discard
              </button>
            </div>
          </div>
        ) : (
          <pre className="mt-2 max-h-96 overflow-auto rounded-xl border border-white/10 bg-black/30 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-zinc-300">
            {draft}
          </pre>
        )}
      </details>

      {open && !editing && (
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className={btnPrimary} disabled={busy} onClick={() => onApprove(p.id)}>
            <IconCheck className="h-4 w-4" /> Approve
          </button>
          <button type="button" className={btnGhost} disabled={busy} onClick={() => setEditing(true)}>
            Edit
          </button>
          <button type="button" className={btnGhost} disabled={busy} onClick={() => onDecline(p.id)}>
            <IconX className="h-4 w-4" /> Decline
          </button>
        </div>
      )}

      {p.status === "approved" && p.skillPath && (
        <p className="mt-3 text-xs text-emerald-300/90">
          The .skill is in Atlas/skill-forge — one save click in the Claude app installs it.
          <span className="mt-0.5 block break-all font-mono text-[10px] text-zinc-500">{p.skillPath}</span>
        </p>
      )}
    </Card>
  );
}

export default function ForgePage() {
  const [proposals, setProposals] = useState<Proposal[] | null>(null);
  const [status, setStatus] = useState<ForgeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flash = useCallback((msg: string) => {
    setNote(msg);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(null), 5000);
  }, []);

  const load = useCallback(() => {
    api<{ proposals: Proposal[] }>({ op: "proposals", limit: 30 })
      .then((r) => setProposals(r.proposals))
      .catch(() => setProposals([]));
    api<ForgeStatus>({ op: "status" })
      .then(setStatus)
      .catch(() => {});
  }, []);

  useEffect(load, [load]);

  async function runNow() {
    setBusy(true);
    flash("Reading the record — a run takes a minute or two.");
    try {
      const r = await api<{ proposed: number; considered: number; error?: string }>({ op: "run" });
      flash(
        r.error
          ? `Run failed: ${r.error}`
          : r.proposed
            ? `${r.proposed} new proposal${r.proposed === 1 ? "" : "s"}.`
            : r.considered
              ? "Nothing new — everything it found is already proposed."
              : "No pattern strong enough this week — zero is a valid answer."
      );
      load();
    } catch (err) {
      flash(err instanceof Error ? err.message : "Run failed.");
    } finally {
      setBusy(false);
    }
  }

  async function approve(id: number) {
    setBusy(true);
    try {
      const r = await api<{ ok: boolean; rang?: boolean }>({ op: "approve", id });
      flash(
        r.ok
          ? "Approved — the .skill is on the PC and you've been texted. The save click in the Claude app is yours."
          : "Approve failed."
      );
      load();
    } catch (err) {
      flash(err instanceof Error ? `Approve failed: ${err.message}` : "Approve failed.");
    } finally {
      setBusy(false);
    }
  }

  async function decline(id: number) {
    setBusy(true);
    try {
      await api({ op: "decline", id });
      flash("Declined — it won't be proposed again.");
      load();
    } catch {
      flash("Decline failed — try again.");
    } finally {
      setBusy(false);
    }
  }

  async function saveDraft(id: number, draft: string): Promise<boolean> {
    setBusy(true);
    try {
      await api({ op: "draft", id, draft });
      flash("Draft saved.");
      load();
      return true;
    } catch (err) {
      flash(err instanceof Error ? err.message : "That draft isn't a valid SKILL.md.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const open = proposals?.filter((p) => p.status === "proposed") ?? [];
  const decided = proposals?.filter((p) => p.status !== "proposed") ?? [];

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <SubNav group="work" />
        <PageHeader
          title="Forge"
          sub="Skills ATLAS proposes from what you keep asking for — drafted, evidenced, one click from yours."
        />

        {note && (
          <p className="animate-in mb-3 text-xs text-amber-300" role="status">
            {note}
          </p>
        )}

        {proposals === null && <div className="shimmer h-40 rounded-2xl" />}

        {proposals !== null && open.length === 0 && (
          <Card className="p-6">
            <EmptyState
              icon={<IconForge className="h-6 w-6" />}
              title="Nothing on the anvil"
              sub={
                status?.lastRunAt
                  ? `Last pass ${timeAgo(status.lastRunAt)} — the next runs with the weekly reflection.`
                  : "The first weekly pass hasn't run yet."
              }
            />
          </Card>
        )}

        <div className="space-y-4">
          {open.map((p) => (
            <ProposalCard
              key={p.id}
              p={p}
              busy={busy}
              onApprove={approve}
              onDecline={decline}
              onSaveDraft={saveDraft}
              flash={flash}
            />
          ))}
        </div>

        {decided.length > 0 && (
          <div className="mt-8">
            <SectionLabel>Decided</SectionLabel>
            <div className="mt-2 space-y-4">
              {decided.map((p) => (
                <ProposalCard
                  key={p.id}
                  p={p}
                  busy={busy}
                  onApprove={approve}
                  onDecline={decline}
                  onSaveDraft={saveDraft}
                  flash={flash}
                />
              ))}
            </div>
          </div>
        )}

        <div className="mt-8 flex flex-wrap items-center justify-between gap-3 text-xs text-zinc-500">
          <span>
            {status
              ? `${status.proposed} open · ${status.approved} approved · ${status.declined} declined` +
                (status.lastRunAt ? ` · last pass ${timeAgo(status.lastRunAt)}` : " · never run") +
                (status.due ? " · due" : "") +
                (status.helper ? "" : " · PC helper offline (Approve needs it)")
              : ""}
          </span>
          <button type="button" className={cn(btnGhost, "shrink-0")} disabled={busy} onClick={runNow}>
            <IconRefresh className="h-4 w-4" /> Run now
          </button>
        </div>
      </div>
    </div>
  );
}
