"use client";

import FinancesView from "./finances-view";
import type { FinancesSnapshot } from "./data";
import type { Filter } from "@/lib/finances";

/**
 * The seam between the server page and the view.
 *
 * FinancesView takes its writer as a prop (`onReview`) instead of calling
 * fetch itself, so the whole component — filtering, the chart, the
 * optimistic row states — can be mounted in a test with a stub that resolves
 * or rejects on command. Testing "what does a failed save look like" is
 * otherwise a matter of intercepting global fetch, which tests the mock.
 *
 * This file is where the real writer is supplied, and it is the only place
 * that knows a network exists.
 *
 * The throw matters: FinancesView treats a rejection as the failure state,
 * so a non-2xx that resolved quietly would render as success and the row
 * would show a value the server never accepted.
 */
export default function FinancesClient({
  snapshot,
  filter,
}: {
  snapshot: FinancesSnapshot;
  filter: Filter;
}) {
  return (
    <FinancesView
      accounts={snapshot.accounts}
      balances={snapshot.balances}
      transactions={snapshot.transactions}
      holdings={snapshot.holdings}
      netWorth={snapshot.netWorth}
      currency={snapshot.currency}
      filter={filter}
      onReview={async (id, reviewed) => {
        const res = await fetch("/api/finances/review", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, reviewed }),
        });
        if (!res.ok) throw new Error(`review failed: ${res.status}`);
      }}
    />
  );
}
