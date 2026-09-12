import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ATLAS_TOOLS, AUTONOMOUS_HELD_TOOLS } from "../toolcatalog";

/**
 * The priorities / to-do list on the Today tab, and ATLAS's access to it.
 *
 * DB behaviour is covered by the route in practice; these pin the contract
 * that is easy to get wrong: the four tools exist with the right shape, the
 * list lives where the Owner asked, and an automation can ADD to the list but
 * cannot check items off or delete them on its own.
 */

const SRC = (...p: string[]) => readFileSync(join(process.cwd(), "src", ...p), "utf8");
const tool = (name: string) => ATLAS_TOOLS.find((t) => t.name === name);

describe("the to-do tools exist and are shaped right", () => {
  it("exposes add / list / complete / remove", () => {
    for (const n of ["add_todo", "list_todos", "complete_todo", "remove_todo"])
      expect(tool(n), `${n} missing from the catalog`).toBeDefined();
  });

  it("requires the fields the handlers read", () => {
    expect((tool("add_todo")!.input_schema as { required?: string[] }).required).toContain("text");
    expect((tool("complete_todo")!.input_schema as { required?: string[] }).required).toContain("id");
    expect((tool("remove_todo")!.input_schema as { required?: string[] }).required).toContain("id");
  });

  it("wires all four into runAtlasTool", () => {
    const tools = SRC("lib", "tools.ts");
    for (const n of ["add_todo", "list_todos", "complete_todo", "remove_todo"])
      expect(tools).toContain(`case "${n}"`);
    expect(tools).toContain('from "./todos"');
  });
});

describe("automation access to the list", () => {
  it("lets an automation ADD and READ (that is how the brief helps)", () => {
    expect(AUTONOMOUS_HELD_TOOLS.has("add_todo")).toBe(false);
    expect(AUTONOMOUS_HELD_TOOLS.has("list_todos")).toBe(false);
  });

  it("HOLDS check-off and delete from automations", () => {
    // An automation must not quietly clear the Owner's to-dos.
    expect(AUTONOMOUS_HELD_TOOLS.has("complete_todo")).toBe(true);
    expect(AUTONOMOUS_HELD_TOOLS.has("remove_todo")).toBe(true);
  });
});

describe("the list is wired into the Today tab", () => {
  it("the Today page renders the To Do List card", () => {
    const today = SRC("app", "(hub)", "today", "page.tsx");
    expect(today).toContain('import TodoList from "@/components/todolist"');
    expect(today).toContain("<TodoList />");
    const card = SRC("components", "todolist.tsx");
    expect(card).toContain("<SectionLabel>To Do List</SectionLabel>");
  });

  it("the API route serves all four verbs", () => {
    const route = SRC("app", "api", "todos", "route.ts");
    for (const verb of ["export async function GET", "export async function POST", "export async function PATCH", "export async function DELETE"])
      expect(route).toContain(verb);
  });

  it("caps item length so the store can't be abused", () => {
    expect(SRC("lib", "todos.ts")).toContain("MAX_TODO_LEN");
  });
});
