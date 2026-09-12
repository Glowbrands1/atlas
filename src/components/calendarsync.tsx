"use client";

import { useEffect } from "react";
import { HEARTBEAT_MS, shouldOfferSync } from "@/lib/calendarheartbeat";

/**
 * a.67 - keep Google Calendar in step, on every page rather than one.
 *
 * Lifted out of the calendar page, where a.18 first built it. It offers a
 * sync when the page opens, whenever the tab comes back to the front, and
 * once a minute while it stays visible. The server collapses bursts into one
 * Google round-trip per SYNC_MIN_GAP_MS, so mounting this app-wide costs
 * almost nothing beyond the requests that would have happened anyway.
 *
 * onChanged fires only when the sync actually moved something, so a caller
 * can reload its view without repainting once a minute for no reason.
 */
export function useCalendarHeartbeat(onChanged?: () => void): void {
  useEffect(() => {
    let stopped = false;
    const tick = () => {
      if (!shouldOfferSync(document.visibilityState, stopped)) return;
      fetch("/api/events?sync=1", { method: "PATCH" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { changed?: number } | null) => {
          if (!stopped && d && (d.changed ?? 0) > 0) onChanged?.();
        })
        .catch(() => {});
    };
    tick();
    const id = setInterval(tick, HEARTBEAT_MS);
    const onVis = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stopped = true;
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [onChanged]);
}
