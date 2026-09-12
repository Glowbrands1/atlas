/**
 * Render /finances to a standalone HTML file, using the synthetic books and
 * no database at all.
 *
 *   npx tsx scripts/preview-finances.tsx && open .preview/finances.html
 *
 * WHY THIS EXISTS. `next build` and `next dev` both refuse to start without
 * real environment variables — deliberately, since a.57 — so there is no way
 * to LOOK at a page on a machine that does not have production credentials
 * on it. The result was that every visual claim about this app was made from
 * reading code. This renders the real component with the real stylesheets,
 * so "it looks right" can be checked instead of asserted.
 *
 * It is not a substitute for the app: no effects run, no fonts are loaded
 * (next/font is a build-time thing), and nothing is interactive. What it
 * proves is layout, colour, contrast, alignment and the token wiring —
 * which is exactly the set of things a test suite cannot see.
 *
 * Both themes are emitted side by side, because a theme that was never
 * looked at in both is a theme that works in one.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { generateBooks } from "../src/lib/synthetic-books";
import {
  EMPTY_FILTER,
  latestBalances,
  netWorth,
  type Account,
  type Balance,
  type Holding,
  type Transaction,
} from "../src/lib/finances";
import FinancesView from "../src/app/(hub)/finances/finances-view";

const books = generateBooks();

const accounts: Account[] = books.accounts.map((a, i) => ({
  id: i + 1,
  name: a.name,
  institution: a.institution,
  kind: a.kind,
  currency: "USD",
  closedAt: a.closedAt,
}));

const idByKey = new Map(books.accounts.map((a, i) => [a.key, i + 1]));

const balanceRows: Balance[] = books.balances.map((b) => ({
  accountId: idByKey.get(b.accountKey) as number,
  asOf: b.asOf,
  balanceCents: b.balanceCents,
}));

const transactions: Transaction[] = books.transactions.map((t, i) => ({
  id: i + 1,
  accountId: idByKey.get(t.accountKey) as number,
  postedAt: t.postedAt,
  description: t.description,
  merchant: t.merchant,
  category: t.category,
  amountCents: t.amountCents,
  pending: t.pending,
  reviewed: t.reviewed,
}));

const holdings: Holding[] = books.holdings.map((h) => ({
  accountId: idByKey.get(h.accountKey) as number,
  symbol: h.symbol,
  name: h.name,
  quantity: h.quantity,
  costBasisCents: h.costBasisCents,
  marketValueCents: h.marketValueCents,
  asOf: h.asOf,
}));

const balances: Record<number, number> = {};
for (const [id, b] of latestBalances(balanceRows)) balances[id] = b.balanceCents;

// Only the most recent six weeks, or the page is a mile long in a screenshot.
const recent = transactions.filter((t) => t.postedAt >= "2026-07-14");

const body = renderToStaticMarkup(
  <FinancesView
    accounts={accounts}
    balances={balances}
    transactions={recent}
    holdings={holdings}
    netWorth={netWorth(accounts, balanceRows)}
    currency="USD"
    filter={EMPTY_FILTER}
  />
);

const css = ["tokens.css", "app.css", "shell.css", "finances.css"]
  .map((f) => readFileSync(new URL(`../src/styles/${f}`, import.meta.url), "utf8"))
  .join("\n");

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Finances preview</title>
<style>${css}</style>
<style>
  /* Preview chrome only — never shipped. Two panes so both themes are
     looked at, because a theme nobody looked at is a theme that works in
     one of them. */
  body { margin: 0; }
  .panes { display: grid; grid-template-columns: 1fr 1fr; min-height: 100vh; }
  /* Each pane states its own ground and ink. Without this both inherit
     body's, which resolves against :root and therefore against the VIEWER's
     OS preference — so the light pane renders light-theme surfaces under
     dark-theme text, and looks like a bug in the app rather than in the
     harness. The real app has one root and cannot hit this. */
  .pane {
    min-width: 0; overflow: hidden; display: flex; flex-direction: column;
    background: var(--surface-1); color: var(--ink);
  }
  .pane > .fin { height: 100vh; }
  @media (max-width: 1100px) { .panes { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<div class="panes">
  <div class="pane" data-theme="light">${body}</div>
  <div class="pane" data-theme="dark">${body}</div>
</div>
</body>
</html>`;

/*
 * tokens.css keys light and dark off :root, and the light palette lives on a
 * BARE :root so the un-stamped "system" state has a complete set. In a
 * two-pane preview neither pane is :root, so both would inherit whatever the
 * viewer's OS asked for — which is how the first run of this script produced
 * two identical dark panes and briefly looked like a broken light theme.
 *
 * Both blocks are lifted verbatim out of tokens.css and re-scoped to the
 * pane. Lifted rather than retyped, so the preview cannot drift from the
 * palette it is previewing.
 */
const tokens = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");

function block(startMarker: string, endMarker: string): string {
  const start = tokens.indexOf(startMarker);
  const end = tokens.indexOf(endMarker);
  if (start < 0 || end < 0) throw new Error(`could not find ${startMarker} in tokens.css`);
  return tokens.slice(start + startMarker.length, tokens.lastIndexOf("}", end));
}

const lightDecls = block(":root {", "@media (prefers-color-scheme: dark)");
const darkDecls = block(':root[data-theme="dark"] {', ':root[data-contrast="high"]');

const paneThemes = `
[data-theme="light"] { ${lightDecls} }
[data-theme="dark"] { ${darkDecls} }
`;

mkdirSync(new URL("../.preview/", import.meta.url), { recursive: true });
writeFileSync(
  new URL("../.preview/finances.html", import.meta.url),
  page.replace("</style>\n</head>", `${paneThemes}</style>\n</head>`)
);

console.log(
  `Wrote .preview/finances.html — ${accounts.length} accounts, ${recent.length} transactions, ${holdings.length} holdings.`
);
