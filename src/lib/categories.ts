/**
 * The memory category whitelist, in a module with no imports.
 *
 * It lived in memory.ts, which imports the database on line 1. That was
 * fine while the only reader was memory.ts itself - but the tool catalog
 * declares this same list as an enum, and a.56 moved the catalog into its
 * own file so the tests could read the REAL schemas instead of copies of
 * them. A test that imports the catalog must not drag a database in behind
 * it, so the shared constant moves to where both can reach it cheaply.
 *
 * memory.ts re-exports it, so every existing import site is unchanged.
 */
export const MEMORY_CATEGORIES = [
  "general",
  "person",
  "project",
  "preference",
  "schedule",
  "operation",
] as const;
