import { parseFilter } from "@/lib/finances";
import { loadFinances } from "./data";
import FinancesClient from "./finances-client";

/**
 * /finances — a server component, which is the first one in this app.
 *
 * Every other hub page is "use client" and fetches its own data from an API
 * route on mount, which means every one of them ships a loading state, a
 * spinner and a whole second round-trip before a single number appears.
 * This page reads the database during the render and sends HTML with the
 * numbers already in it.
 *
 * `dynamic = "force-dynamic"` is deliberate rather than defensive. Balances
 * change; a cached finances page is a page confidently showing yesterday's
 * money, and that is exactly the "never hide stale data" case.
 *
 * The filter is parsed HERE as well as in the client, so the first paint is
 * already filtered. A URL with ?category=dining must not render everything
 * and then narrow — that flash is the page contradicting itself.
 */
export const dynamic = "force-dynamic";

export const metadata = {
  title: "Finances · A.T.L.A.S.",
};

export default async function FinancesPage({
  searchParams,
}: {
  // Next 16 hands these over as a promise. Typed by hand rather than with
  // the generated PageProps helper, because `next typegen` needs real
  // environment variables and this project's typecheck runs without them.
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [params, snapshot] = await Promise.all([searchParams, loadFinances()]);
  const filter = parseFilter(params);

  if (snapshot.empty) {
    return (
      <div className="fin">
        <div className="fin-inner">
          <header className="fin-head">
            <div>
              <h1>Finances</h1>
              <p>No accounts yet.</p>
            </div>
          </header>
          <section className="fin-card">
            <p className="fin-empty">
              The finance tables exist but hold nothing. Run{" "}
              <code>drizzle/0005_finances.sql</code>, then seed synthetic books
              with <code>src/db/seed-finances.ts</code>.
            </p>
          </section>
        </div>
      </div>
    );
  }

  return <FinancesClient snapshot={snapshot} filter={filter} />;
}
