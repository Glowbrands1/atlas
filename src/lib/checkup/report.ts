import { getProvider } from "@/lib/providers";
import { APP_VERSION } from "@/lib/version";
import type { StepResult } from "./shared";

// The report
const BRIEF_RULES = [
  "You are writing for the Owner, who reads on their phone between real-world jobs.",
  "",
  "Produce EXACTLY two blocks of markdown and nothing else.",
  "",
  "Block one, these three headings verbatim and no others:",
  "WHAT I DID",
  "- one line per bullet, outcome not journey, at most 5 bullets",
  "WHAT WENT WRONG",
  "- defects found and failures hit; pre-existing problems labelled as pre-existing; write 'Nothing' if truly nothing",
  "NEXT STEPS",
  "- ordered, each starting with a verb; mark anything needing the Owner personally with (you) and put those first",
  "",
  "Block two, a scorecard:",
  "RATE - ATLAS deep check - Overall: X/10",
  "then a markdown table with the columns: Criterion | /10 | Why (one line) | Top fix",
  "Rows: Functionality & correctness, Security & auth boundaries, Data integrity & persistence,",
  "Performance & responsiveness, Error handling & recovery, Production/deployment readiness.",
  "Then one line starting 'Overall justification:' and one line starting 'Biggest lever:'.",
  "",
  "Rules: score only what the evidence covers; an unexamined area is 'not assessed', never a guessed number.",
  "Never average around a critical defect - cap the overall at the worst load-bearing criterion and say so.",
  "10 means you would defend the score to a hostile expert.",
  "Be honest: an inflated score sends the Owner's next hours to the wrong place.",
  "No preamble, no sign-off, no offer to help further.",
].join("\n");

export async function writeReport(results: StepResult[]): Promise<Record<string, unknown>> {
  const all = results.flatMap((r) => r.findings.map((f) => ({ step: r.title, ...f })));
  const tally = {
    critical: all.filter((f) => f.severity === "critical").length,
    high: all.filter((f) => f.severity === "high").length,
    medium: all.filter((f) => f.severity === "medium").length,
    low: all.filter((f) => f.severity === "low").length,
  };
  const repaired = results.flatMap((r) => r.repaired);
  const evidence = JSON.stringify(
    {
      version: APP_VERSION,
      steps: results.map((r) => ({ step: r.title, status: r.status, ms: r.ms, metrics: r.metrics, findings: r.findings })),
      tally,
      repaired,
    },
    null,
    1
  ).slice(0, 60000);

  try {
    const reply = await getProvider("anthropic").chat(
      BRIEF_RULES,
      [{ role: "user", content: "Here is the raw evidence from a full deep check of ATLAS. Write the brief and the scorecard.\n\n" + evidence }],
      // a.25: 1800 cut the scorecard off mid-table on the first real run -
      // reasoning tokens come out of the same budget. A truncated report is
      // worse than a short one because it looks complete until the last row.
      // a.85: the brief is a paragraph over structured evidence - fast tier.
      { maxTokens: 4000, tier: "fast" }
    );
    return { markdown: reply.content, tally, repaired, findings: all };
  } catch (err) {
    const lines = [
      "WHAT I DID",
      "- Ran " + results.length + " gates across the whole project.",
      "- " + results.filter((r) => r.status === "pass").length + " gates passed clean.",
      repaired.length ? "- Applied " + repaired.length + " safe repairs." : "- No safe repairs were needed.",
      "",
      "WHAT WENT WRONG",
      all.length ? all.slice(0, 6).map((f) => "- [" + f.severity + "] " + f.step + ": " + f.text).join("\n") : "- Nothing",
      "",
      "NEXT STEPS",
      "- Fix the highest-severity finding above first.",
      "- Re-run the deep check to confirm.",
      "",
      "(The report writer could not reach Claude: " + (err instanceof Error ? err.message.slice(0, 120) : "unknown") + ")",
    ];
    return { markdown: lines.join("\n"), tally, repaired, findings: all };
  }
}
