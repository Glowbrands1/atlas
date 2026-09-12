import { NextRequest, NextResponse } from "next/server";
import {
  listTodos,
  addTodo,
  setTodoDone,
  deleteTodo,
  clearDoneTodos,
  MAX_TODO_LEN,
} from "@/lib/todos";

/**
 * The priorities / to-do list. Session-gated by proxy.ts, so only the Owner
 * reaches it — no per-route auth needed.
 *
 *   GET                          -> { todos }
 *   POST   { text }              -> { todo }            add one
 *   PATCH  { id, done }          -> { ok }              check / un-check
 *   DELETE { id } | { clearDone } -> { ok } | { cleared } remove one / all done
 */
export async function GET() {
  return NextResponse.json({ todos: await listTodos() });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text) return NextResponse.json({ error: "text required" }, { status: 400 });
  if (text.length > MAX_TODO_LEN)
    return NextResponse.json({ error: `keep it under ${MAX_TODO_LEN} characters` }, { status: 400 });
  return NextResponse.json({ todo: await addTodo(text) });
}

// int4 range — anything past this throws "integer out of range" in Postgres,
// so a plausible-looking big number must be rejected here, not at the DB.
const validId = (id: number) => Number.isInteger(id) && id > 0 && id <= 2147483647;

export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const id = Number(body?.id);
  if (!validId(id)) return NextResponse.json({ error: "id required" }, { status: 400 });
  if (typeof body?.done !== "boolean")
    return NextResponse.json({ error: "done must be true or false" }, { status: 400 });
  const ok = await setTodoDone(id, body.done);
  if (!ok) return NextResponse.json({ error: "no such item" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (body?.clearDone === true)
    return NextResponse.json({ ok: true, cleared: await clearDoneTodos() });
  const id = Number(body?.id);
  if (!validId(id)) return NextResponse.json({ error: "id required" }, { status: 400 });
  const ok = await deleteTodo(id);
  if (!ok) return NextResponse.json({ error: "no such item" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
