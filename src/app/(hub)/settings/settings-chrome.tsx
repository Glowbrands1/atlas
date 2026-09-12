"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { SETTINGS_GROUP } from "@/lib/nav";
import { IconArrowUpRight } from "@/components/icons";
import { SECTIONS, sectionFor, sectionGroups } from "./sections";

/**
 * The chrome every settings room sits in: the title, the row that moves
 * between Settings / System / Status / Memory / Automations, and the rail
 * that moves between the rooms.
 *
 * It lives in the LAYOUT rather than in each page, so switching rooms
 * re-renders only the room. Next keeps a layout mounted across a navigation
 * between its children, which means the rail does not flash, the scroll
 * position of the rail survives, and only the room's own JavaScript is
 * fetched.
 *
 * THE GROUP ROW IS NOT components/subnav.tsx, and the reason is visual
 * rather than architectural: SubNav paints `bg-white/[0.08] text-zinc-100`,
 * which is near-white type on a near-transparent ground — correct on the
 * dark Ember pages it was written for, and unreadable on this route's light
 * surface. It reads the SAME SETTINGS_GROUP data, so the two rows can never
 * list different pages; only the paint differs. When SubNav is rebuilt this
 * block is deleted and the component comes back.
 *
 * The rail is rendered once and restyled by media query — one list, one
 * order, one set of hrefs. Rendering a separate phone list and desktop list
 * is how a link ends up reachable in one layout and missing in the other.
 */
export default function SettingsChrome({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const active = sectionFor(pathname);
  // A pathname the rail does not know is still inside the workspace — a room
  // added without being registered. Falling back to the index is wrong (it
  // would light Overview for a page that is not Overview), so nothing lights.
  const activeHref = active?.href ?? null;

  const railRef = useRef<HTMLElement | null>(null);

  /*
   * Below 900px the rail is a horizontal strip, and with nine rooms in it
   * the last three are off the right edge. Land on /settings/security from
   * the sidebar and the tab for the room you are IN is not on screen — the
   * nav silently says you are nowhere.
   *
   * scrollLeft is set directly rather than calling scrollIntoView, which
   * also scrolls ANCESTORS: on a page this tall that yanks the reader past
   * the heading of the room they just opened. This touches one axis of one
   * element and does nothing at all when the strip is not scrollable, which
   * is every width at or above the breakpoint.
   */
  useEffect(() => {
    const rail = railRef.current;
    if (!rail || rail.scrollWidth <= rail.clientWidth) return;
    const current = rail.querySelector<HTMLElement>('[aria-current="page"]');
    if (!current) return;
    rail.scrollLeft = Math.max(
      0,
      current.offsetLeft - (rail.clientWidth - current.offsetWidth) / 2
    );
  }, [activeHref]);

  return (
    <div className="set">
      <div className="set-inner">
        <header className="set-head">
          <div>
            <h1>Settings</h1>
            <p>Every dial, in one place. Nothing hidden.</p>
          </div>
          <Link href="/system" className="set-link">
            System map <IconArrowUpRight />
          </Link>
        </header>

        <nav className="set-groupnav" aria-label="Settings sections">
          {SETTINGS_GROUP.map((e) => (
            <Link
              key={e.href}
              href={e.href}
              title={e.hint}
              // The workspace's own pages all live under /settings, so the
              // Settings entry stays current in every room rather than
              // unlighting the moment you open one.
              aria-current={
                e.href === "/settings"
                  ? pathname.startsWith("/settings")
                    ? "page"
                    : undefined
                  : pathname === e.href
                    ? "page"
                    : undefined
              }
            >
              {e.label}
            </Link>
          ))}
        </nav>

        <div className="set-workspace">
          <nav className="set-rail" aria-label="Settings rooms" ref={railRef}>
            {sectionGroups().map((g) => (
              <div key={g.group} className="set-rail-group">
                <p className="set-rail-label">{g.label}</p>
                {g.sections.map((s) => (
                  <Link
                    key={s.href}
                    href={s.href}
                    title={s.blurb}
                    aria-current={s.href === activeHref ? "page" : undefined}
                  >
                    {s.label}
                  </Link>
                ))}
              </div>
            ))}
          </nav>

          {/* `key` on the room forces the entrance animation to replay per
              room. Without it React reuses the element across a navigation
              and the fade runs once, on the first room only. */}
          <div className="set-body" key={activeHref ?? pathname}>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Re-exported so a test can assert the rail and the data agree. */
export { SECTIONS };
