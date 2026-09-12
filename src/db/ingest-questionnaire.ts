/**
 * Ingest the Owner's filled-out QUESTIONNAIRE.md into ATLAS's memory.
 *
 *   npx tsx src/db/ingest-questionnaire.ts QUESTIONNAIRE.md
 *
 * Parses every answered question, then (if a brain has a live key) converts
 * each Q/A into clean, self-contained memory sentences via the extraction
 * prompt. Without a key, stores the raw Q/A pairs so nothing is lost —
 * re-running later with a key upgrades nothing retroactively, so prefer
 * running this once keys are set.
 * Re-runs are safe: exact-duplicate memories are skipped.
 */
import { readFileSync } from "fs";
import { db, memories } from "./index";
import { getProvider } from "../lib/providers";
import { parseFacts } from "../lib/learning";
import { sql } from "drizzle-orm";

interface QA {
  question: string;
  answer: string;
  category: string;
  importance: number;
}

function parseQuestionnaire(text: string): QA[] {
  const out: QA[] = [];
  let category = "general";
  let importance = 3;
  let question: string | null = null;
  let answerLines: string[] = [];
  let inAnswer = false;

  const flush = () => {
    if (question && answerLines.join("\n").trim()) {
      out.push({
        question,
        answer: answerLines.join("\n").trim(),
        category,
        importance,
      });
    }
    question = null;
    answerLines = [];
    inAnswer = false;
  };

  for (const line of text.split("\n")) {
    const section = line.match(
      /^##\s+.*\[category:\s*(\w+)(?:,\s*importance:\s*(\d))?\]/
    );
    if (section) {
      flush();
      category = section[1];
      importance = section[2] ? Number(section[2]) : 3;
      continue;
    }
    const q = line.match(/^(\d+)\.\s+(.+)/);
    if (q) {
      flush();
      question = q[2].trim();
      continue;
    }
    if (/^A:/.test(line)) {
      inAnswer = true;
      answerLines.push(line.replace(/^A:\s*/, ""));
      continue;
    }
    if (inAnswer && !line.startsWith("#") && !line.startsWith("---")) {
      answerLines.push(line);
    }
  }
  flush();
  return out;
}

const CONVERSION_SYSTEM = `You are the memory-formation module of ATLAS, the Owner's personal AI. Below are question/answer pairs from the Owner's onboarding questionnaire. Convert them into durable, self-contained memory sentences about the Owner (no pronouns without referents; each fact stands alone).

Respond with ONLY a JSON array, no prose, no code fences:
[{"content":"...","category":"<given category>","importance":<given importance>}]

Split multi-part answers into multiple facts. Preserve the Owner's meaning exactly — do not embellish or infer beyond what they wrote.`;

async function insertFact(content: string, category: string, importance: number) {
  const [dupe] = await db
    .select({ id: memories.id })
    .from(memories)
    .where(sql`lower(${memories.content}) = lower(${content})`)
    .limit(1);
  if (dupe) return false;
  await db.insert(memories).values({
    content,
    category,
    importance,
    source: "import",
    sourceRef: "questionnaire",
  });
  return true;
}

async function main() {
  const path = process.argv[2] ?? "QUESTIONNAIRE.md";
  const text = readFileSync(path, "utf8");
  const pairs = parseQuestionnaire(text);
  console.log(`Parsed ${pairs.length} answered questions.`);
  if (pairs.length === 0) {
    console.log("Nothing to ingest — fill in some A: lines first.");
    process.exit(0);
  }

  const provider = getProvider();
  let added = 0;
  let skipped = 0;

  if (provider.id === "stub") {
    console.log("No API key set — storing raw Q/A pairs verbatim.");
    for (const p of pairs) {
      const ok = await insertFact(
        `Q: ${p.question} — the Owner's answer: ${p.answer}`,
        p.category,
        p.importance
      );
      if (ok) added++; else skipped++;
    }
  } else {
    console.log(`Converting via ${provider.id} in batches...`);
    const BATCH = 10;
    for (let i = 0; i < pairs.length; i += BATCH) {
      const batch = pairs.slice(i, i + BATCH);
      const payload = batch
        .map(
          (p) =>
            `[category: ${p.category}, importance: ${p.importance}]\nQ: ${p.question}\nA: ${p.answer}`
        )
        .join("\n\n");
      try {
        const { content } = await provider.chat(CONVERSION_SYSTEM, [
          { role: "user", content: payload },
        ]);
        const facts = parseFacts(content);
        if (facts.length === 0) throw new Error("no facts parsed");
        for (const f of facts) {
          const ok = await insertFact(f.content, f.category, f.importance);
          if (ok) added++; else skipped++;
        }
        console.log(`  batch ${i / BATCH + 1}: ${facts.length} facts`);
      } catch (err) {
        console.error(`  batch ${i / BATCH + 1} failed, storing raw:`, err);
        for (const p of batch) {
          const ok = await insertFact(
            `Q: ${p.question} — the Owner's answer: ${p.answer}`,
            p.category,
            p.importance
          );
          if (ok) added++; else skipped++;
        }
      }
    }
  }

  console.log(`Done. ${added} memories added, ${skipped} duplicates skipped.`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
