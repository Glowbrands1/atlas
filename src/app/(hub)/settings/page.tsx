import OverviewView from "./overview-view";

/**
 * /settings — the index room.
 *
 * Every room in this workspace follows the same two-file shape the /finances
 * rebuild established: a thin page.tsx that Next routes to, and a view that
 * holds the markup and the state. The seam is worth the extra file — the
 * view can be mounted in a test without a router, and the page is the only
 * place that knows about routing at all.
 */
export default function SettingsPage() {
  return <OverviewView />;
}
