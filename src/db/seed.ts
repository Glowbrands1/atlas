import { db, projects, projectEntries, preferences, memories } from "./index";

async function seed() {
  const [acme] = await db
    .insert(projects)
    .values({
      name: "Acme",
      status: "active",
      summary: "One of the Owner's two current flagship projects.",
      details: "Details to be filled in by the Owner via ATLAS.",
    })
    .onConflictDoNothing()
    .returning({ id: projects.id });

  const [orion] = await db
    .insert(projects)
    .values({
      name: "Orion",
      status: "active",
      summary: "One of the Owner's two current flagship projects.",
      details: "Details to be filled in by the Owner via ATLAS.",
    })
    .onConflictDoNothing()
    .returning({ id: projects.id });

  if (acme) {
    await db.insert(projectEntries).values({
      projectId: acme.id,
      kind: "note",
      content: "Acme registered in ATLAS at project creation. The Owner to brief ATLAS on specifics.",
    });
  }
  if (orion) {
    await db.insert(projectEntries).values({
      projectId: orion.id,
      kind: "note",
      content: "Orion registered in ATLAS at project creation. The Owner to brief ATLAS on specifics.",
    });
  }

  await db
    .insert(preferences)
    .values([
      {
        category: "communication",
        key: "progress_updates",
        value: "Short progress updates during any work longer than ~5 minutes, unprompted.",
      },
      {
        category: "communication",
        key: "summaries",
        value: "Compressed briefs, never long narrative summaries.",
      },
      {
        category: "work",
        key: "verification",
        value: "Run a whole-project verification check after any substantial change.",
      },
      {
        category: "work",
        key: "notifications",
        value: "Notify the Owner when a task completes, blocks on their input, or a limit approaches.",
      },
      {
        category: "work",
        key: "handoff_files",
        value: "All handoff/context files must be compacted: terse, deduplicated, essentials only.",
      },
    ])
    .onConflictDoNothing();

  await db.insert(memories).values([
    {
      content:
        "ATLAS is the nervous system of the Owner's main hub: all projects past/present/future, preferences, schedule, scheduled prompts, and consultation with other AI systems — controlled by the Owner, run by ATLAS.",
      category: "operation",
      source: "import",
      importance: 5,
    },
    {
      content: "the Owner's current flagship projects are Acme and Orion.",
      category: "project",
      source: "import",
      importance: 5,
    },
    {
      content: "the Owner's timezone is America/Chicago.",
      category: "schedule",
      source: "import",
      importance: 4,
    },
    {
      content:
        "ATLAS was built starting 2026-08-15. Stack: Next.js on Vercel, Neon Postgres, Claude API brain with multi-provider architecture for OpenAI/Grok later.",
      category: "operation",
      source: "import",
      importance: 4,
    },
  ]);

  console.log("Seed complete.");
  process.exit(0);
}

seed().catch((e) => {
  console.error(e);
  process.exit(1);
});
