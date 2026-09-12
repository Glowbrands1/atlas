"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Todo } from "@/lib/todos";
import { Card, SectionLabel, cn, getJSON, sendJSON, inputBase } from "@/components/ui";
import { IconPlus, IconCheck, IconTrash } from "@/components/icons";

/**
 * To Do List — the Owner's list on the Today tab.
 *
 * Add a line, check it off, delete it. Kept fast and forgiving: every action
 * updates the screen immediately and reconciles with the server, so it never
 * feels like it's waiting on the network. ATLAS writes to the same list
 * through /api/todos, so what she adds by voice shows up here on the next load.
 */
export default function TodoList() {
  const [todos, setTodos] = useState<Todo[] | null>(null);
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    getJSON<{ todos: Todo[] }>("/api/todos")
      .then((d) => setTodos(d.todos))
      .catch(() => setTodos([]));
  }, []);
  useEffect(load, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const value = text.trim();
    if (!value || adding) return;
    setAdding(true);
    setText("");
    try {
      const res = await sendJSON("/api/todos", { text: value });
      if (res.ok) {
        const { todo } = (await res.json()) as { todo: Todo };
        setTodos((cur) => [todo, ...(cur ?? []).filter((t) => !t.done), ...(cur ?? []).filter((t) => t.done)]);
      } else {
        setText(value); // give it back so nothing is lost
      }
    } catch {
      setText(value);
    } finally {
      setAdding(false);
      inputRef.current?.focus();
    }
  }

  async function toggle(t: Todo) {
    const done = !t.done;
    // Optimistic: flip it, then re-sort open-first.
    setTodos((cur) => {
      const next = (cur ?? []).map((x) => (x.id === t.id ? { ...x, done } : x));
      return [...next.filter((x) => !x.done), ...next.filter((x) => x.done)];
    });
    const res = await sendJSON("/api/todos", { id: t.id, done }, "PATCH").catch(() => null);
    if (!res || !res.ok) load(); // reconcile on failure
  }

  async function remove(t: Todo) {
    setTodos((cur) => (cur ?? []).filter((x) => x.id !== t.id));
    const res = await sendJSON("/api/todos", { id: t.id }, "DELETE").catch(() => null);
    if (!res || !res.ok) load();
  }

  async function clearDone() {
    setTodos((cur) => (cur ?? []).filter((x) => !x.done)); // optimistic
    const res = await sendJSON("/api/todos", { clearDone: true }, "DELETE").catch(() => null);
    if (!res || !res.ok) load();
  }

  const open = (todos ?? []).filter((t) => !t.done).length;
  const doneCount = (todos ?? []).length - open;

  return (
    <Card className="animate-in d3 p-5">
      <div className="flex items-center justify-between">
        <SectionLabel>To Do List</SectionLabel>
        {todos && todos.length > 0 && (
          <span className="flex items-center gap-2 text-[11px] text-zinc-600">
            <span>
              {open} open{doneCount > 0 ? ` · ${doneCount} done` : ""}
            </span>
            {doneCount > 0 && (
              <button
                onClick={clearDone}
                className="rounded px-1.5 py-0.5 text-zinc-500 transition hover:bg-zinc-800/50 hover:text-zinc-300"
              >
                Clear done
              </button>
            )}
          </span>
        )}
      </div>

      <form onSubmit={add} className="mt-3 flex items-center gap-2">
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Add a to-do…"
          maxLength={500}
          className={cn(inputBase, "flex-1")}
          aria-label="Add a to-do"
        />
        <button
          type="submit"
          disabled={!text.trim() || adding}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-400 text-zinc-950 transition hover:bg-emerald-300 disabled:opacity-40"
          aria-label="Add"
        >
          <IconPlus className="h-4 w-4" />
        </button>
      </form>

      <ul className="mt-3 space-y-1">
        {(todos ?? []).map((t) => (
          <li
            key={t.id}
            className="group flex items-center gap-2 rounded-lg px-1 py-1.5 hover:bg-zinc-800/40"
          >
            <button
              onClick={() => toggle(t)}
              className={cn(
                "flex h-5 w-5 shrink-0 items-center justify-center rounded-[6px] border transition",
                t.done
                  ? "border-emerald-500 bg-emerald-500 text-white"
                  : "border-zinc-600 text-transparent hover:border-emerald-400"
              )}
              aria-label={t.done ? "Mark not done" : "Mark done"}
              aria-pressed={t.done}
            >
              <IconCheck className="h-3.5 w-3.5" />
            </button>
            <span
              className={cn(
                "flex-1 text-sm",
                t.done ? "text-zinc-500 line-through" : "text-zinc-200"
              )}
            >
              {t.text}
            </span>
            <button
              onClick={() => remove(t)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-600 opacity-0 transition hover:bg-zinc-700/50 hover:text-rose-400 group-hover:opacity-100"
              aria-label="Delete"
            >
              <IconTrash className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>

      {todos && todos.length === 0 && (
        <p className="mt-3 text-sm text-zinc-500">
          Nothing yet. Add your first to-do above — or just tell ATLAS “add ___ to my list.”
        </p>
      )}
    </Card>
  );
}
