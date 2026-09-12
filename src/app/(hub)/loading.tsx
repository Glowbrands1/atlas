/**
 * Instant skeleton shown while a hub route loads.
 *
 * Before this, switching pages left the previous content on screen (or a blank
 * well) until the new client page mounted and its data fetch returned — which
 * read as lag. This paints structure immediately on every navigation; the
 * shell (sidebar) stays put because it lives in the layout, so only the
 * content area swaps to this and then to the real page.
 *
 * Neutral, theme-aware, and cheap: a few pulsing blocks, no data, no JS.
 */
export default function HubLoading() {
  return (
    <div className="h-full overflow-hidden" aria-busy="true" aria-label="Loading">
      <div className="mx-auto max-w-6xl animate-pulse px-4 py-8 sm:px-6">
        <div className="mb-8">
          <div className="h-3 w-28 rounded bg-zinc-800/60" />
          <div className="mt-3 h-9 w-72 max-w-full rounded bg-zinc-800/60" />
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="h-56 rounded-2xl bg-zinc-900/50 lg:col-span-2" />
          <div className="h-56 rounded-2xl bg-zinc-900/50" />
          <div className="h-40 rounded-2xl bg-zinc-900/50" />
          <div className="h-40 rounded-2xl bg-zinc-900/50 lg:col-span-2" />
        </div>
      </div>
    </div>
  );
}
