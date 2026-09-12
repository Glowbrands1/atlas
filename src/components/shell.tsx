"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { getJSON } from "./ui";
import ThemeControls from "./theme-controls";
import { useCalendarHeartbeat } from "./calendarsync";

// The search palette and the chat are lazy: neither belongs in the shared
// bundle of a page that never opens them. a.123: the corner voice orb
// (VoiceDock) is no longer mounted here - voice moved to its own page at
// /voice, by the Owner's ruling. The component stays in the tree for the
// record and for the settings rooms that still reference its machinery.
const SearchPalette = dynamic(() => import("./search"), { ssr: false });
const AtlasChat = dynamic(() => import("./chat"), { ssr: false });
import type { Status } from "@/lib/types";
import { GROUPS, PRIMARY, topLevelFor, type NavEntry } from "@/lib/nav";
import { isRebuilt } from "@/lib/theme";
import {
  IconArrowUpRight,
  IconBrain,
  IconCalendar,
  IconChat,
  IconCoins,
  IconCouncil,
  IconEye,
  IconFolder,
  IconForge,
  IconGear,
  IconInbox,
  IconLedger,
  IconLogout,
  IconMenu,
  IconPulse,
  IconSearch,
  IconSignal,
  IconSparkle,
  IconSun,
  IconSystem,
  IconX,
} from "./icons";

/**
 * The shell — s07, the Hub B format.
 *
 * WHAT CHANGED, AND WHY.
 *
 * 1. The sidebar is gone. Navigation is a TOP BAR: the seven top-level
 *    entries from src/lib/nav.ts as a hairline tab row, with the wordmark on
 *    the left and search / status / Ask ATLAS on the right. Grouped pages
 *    (Calendar under Today, Watch under Work, Memory under Settings…) are
 *    reached from the sub-nav row each of those pages already draws. The
 *    grouping itself stays in nav.ts, where it is tested without React.
 *
 * 2. ATLAS is a PANEL, not only a page. "Ask ATLAS" opens the chat as a
 *    26rem column beside whatever route is open — a flex sibling, so the
 *    page narrows rather than being covered, and toggling it animates
 *    opacity, never width. On the Chat route itself the button is not
 *    shown (the page IS the chat). On the phone it links to the Chat tab.
 *
 * 3. Theme controls left the chrome. Dark is the designed default now
 *    (tokens.css); the dials live in Settings → Appearance and in the
 *    phone menu sheet.
 *
 * WHAT DELIBERATELY DID NOT CHANGE: the voice dock, the ⌘K palette, the
 * calendar heartbeat, the service-worker registration, the visualViewport
 * keyboard handling, the phone menu sheet and its focus trap, and the
 * route-well / isRebuilt ground logic. Those are features, and a restyle is
 * not a licence to drop them.
 */
const ICONS: Record<string, typeof IconChat> = {
  "/": IconChat,
  "/today": IconSun,
  "/calendar": IconCalendar,
  "/projects": IconFolder,
  "/finances": IconCoins,
  "/ledger": IconLedger,
  "/watch": IconEye,
  "/forge": IconForge,
  "/messages": IconInbox,
  "/memory": IconBrain,
  "/learning": IconCouncil,
  "/automations": IconPulse,
  "/system": IconSystem,
  "/status": IconSignal,
  "/settings": IconGear,
};

/** Children of a group parent, excluding the parent's own entry. */
const SUB: Record<string, NavEntry[]> = Object.fromEntries(
  Object.entries(GROUPS).map(([parent, entries]) => [
    parent,
    entries.filter((e) => e.href !== parent),
  ])
);

const MOBILE_TABS = PRIMARY.slice(0, 4);

function Mark({ live }: { live: boolean | null }) {
  return (
    <span
      className="shell-mark"
      data-live={live === null ? "null" : String(live)}
      role="img"
      aria-label={
        live === null
          ? "ATLAS status unknown"
          : live
            ? "ATLAS online"
            : "ATLAS offline — check status"
      }
      title={
        live === null ? "A.T.L.A.S." : live ? "A.T.L.A.S. — online" : "A.T.L.A.S. — check status"
      }
    />
  );
}

function Wordmark({ live, full = false }: { live: boolean | null; full?: boolean }) {
  return (
    <>
      <Mark live={live} />
      <span className="shell-wordmark">
        <b>A.T.L.A.S.</b>
        {full && <span>Autonomous Task &amp; Life Administration System</span>}
      </span>
    </>
  );
}

/** The seven top-level entries, as the tab row in the top bar. */
function TopTabs({ pathname }: { pathname: string }) {
  const top = topLevelFor(pathname);
  return (
    <nav className="shell-tabsnav" aria-label="Primary">
      {PRIMARY.map((entry) => (
        <Link
          key={entry.href}
          href={entry.href}
          title={entry.hint}
          aria-current={pathname === entry.href ? "page" : undefined}
          data-active={top === entry.href ? "true" : undefined}
        >
          {entry.label}
        </Link>
      ))}
    </nav>
  );
}

/** Every route, for the phone menu sheet. */
function NavList({
  pathname,
  onNavigate,
  onSearch,
}: {
  pathname: string;
  onNavigate?: () => void;
  onSearch?: () => void;
}) {
  const top = topLevelFor(pathname);
  return (
    <>
      {onSearch && (
        <button
          type="button"
          className="shell-link"
          onClick={() => {
            onNavigate?.();
            onSearch();
          }}
          aria-label="Search conversations and memories"
          aria-keyshortcuts="Meta+K Control+K"
        >
          <IconSearch />
          <span>Search</span>
          <kbd>⌘K</kbd>
        </button>
      )}
      {PRIMARY.map((entry) => {
        const Icon = ICONS[entry.href] ?? IconChat;
        const open = top === entry.href;
        const children = open ? SUB[entry.href] : undefined;
        return (
          <div key={entry.href}>
            <Link
              href={entry.href}
              title={entry.hint}
              onClick={onNavigate}
              className="shell-link"
              aria-current={pathname === entry.href ? "page" : undefined}
              data-active={open ? "true" : undefined}
            >
              <Icon />
              <span>{entry.label}</span>
            </Link>
            {children && children.length > 0 && (
              <div className="shell-sub" aria-label={`${entry.label} sections`}>
                {children.map((s) => {
                  const SIcon = ICONS[s.href] ?? IconChat;
                  return (
                    <Link
                      key={s.href}
                      href={s.href}
                      title={s.hint}
                      onClick={onNavigate}
                      className="shell-link"
                      aria-current={pathname === s.href ? "page" : undefined}
                    >
                      <SIcon />
                      <span>{s.label}</span>
                    </Link>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

export default function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [status, setStatus] = useState<Status | null>(null);
  /*
   * The phone menu sheet is plain boolean state, closed by listening for
   * navigation (see the popstate handler below), never derived from the
   * route — deriving it produced a drawer that reopened itself on the iOS
   * back gesture.
   */
  const [drawer, setDrawer] = useState(false);
  const [search, setSearch] = useState(false);
  /* The Ask ATLAS panel. Plain state; hidden by render on the Chat route. */
  const [chat, setChat] = useState(false);
  const openSearch = useCallback(() => setSearch(true), []);
  const closeSearch = useCallback(() => setSearch(false), []);
  // ⌘K / Ctrl-K opens search. Inlined so the heavy palette module is not
  // imported just to register a key listener.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openSearch();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openSearch]);

  // a.67: Google Calendar keeps itself in step on EVERY page, not just the
  // calendar one. The server throttles the real Google call.
  useCalendarHeartbeat();

  useEffect(() => {
    if ("serviceWorker" in navigator)
      navigator.serviceWorker.register("/sw.js").catch(() => {});
  }, []);

  useEffect(() => {
    getJSON<Status>("/api/status")
      .then(setStatus)
      .catch(() => {});
  }, []);

  // ── Mobile keyboard handling (carried over verbatim) ─────────────
  // iOS overlays the keyboard instead of resizing the layout. Track the
  // visual viewport and expose the keyboard height as --kb so the app can
  // lift the composer above it (see shell.css), hiding the tab bar while
  // typing. scrollTo(0,0) cancels Safari's auto-pan.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const onChange = () => {
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty("--kb", `${kb}px`);
      document.documentElement.classList.toggle("kb-open", kb > 80);
      if (kb > 80) window.scrollTo(0, 0);
    };
    vv.addEventListener("resize", onChange);
    vv.addEventListener("scroll", onChange);
    return () => {
      vv.removeEventListener("resize", onChange);
      vv.removeEventListener("scroll", onChange);
      document.documentElement.classList.remove("kb-open");
    };
  }, []);

  /*
   * The phone menu sheet: Escape closes it, focus is trapped inside it, and
   * focus returns to the control that opened it. It claims aria-modal, so it
   * has to behave like a modal.
   */
  const drawerRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!drawer) {
      openerRef.current?.focus?.();
      openerRef.current = null;
      return;
    }
    const node = drawerRef.current;
    if (!node) return;

    const focusable = () =>
      [
        ...node.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])'
        ),
      ].filter((el) => el.offsetParent !== null || el === document.activeElement);

    focusable()[0]?.focus();

    // Closing on navigation is done by LISTENING: every link in the sheet
    // calls onNavigate; the browser's own back/forward is a popstate.
    const onPop = () => setDrawer(false);
    window.addEventListener("popstate", onPop);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDrawer(false);
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusable();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey && (active === first || !node.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("popstate", onPop);
    };
  }, [drawer]);

  const openDrawer = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    openerRef.current = e.currentTarget;
    setDrawer(true);
  }, []);

  const live =
    status === null
      ? null
      : status.providers.some((p) => p.id === "anthropic" && p.available);

  const onChatRoute = pathname === "/";
  const chatOpen = chat && !onChatRoute;

  async function signOut() {
    setDrawer(false);
    await fetch("/api/logout", { method: "POST" }).catch(() => {});
    router.push("/login");
    router.refresh();
  }

  return (
    <div className="shell">
      {/* ── Top bar ── */}
      <header className="shell-top">
        <div className="shell-top-inner">
          <Link href="/today" className="shell-brand">
            <Wordmark live={live} full />
          </Link>

          <TopTabs pathname={pathname} />

          <div className="shell-actions">
            <button
              type="button"
              onClick={openSearch}
              className="shell-chip"
              aria-label="Search conversations and memories"
              aria-keyshortcuts="Meta+K Control+K"
            >
              <IconSearch />
              <span className="shell-chip-label">Search</span>
              <kbd>⌘K</kbd>
            </button>

            <Link
              href="/status"
              className="shell-chip shell-chip--status"
              data-live={live === null ? "null" : String(live)}
              title={
                status
                  ? `${status.memory.memories} memories · ${status.memory.projects} projects`
                  : "A.T.L.A.S."
              }
            >
              <span className="shell-dot" aria-hidden="true" />
              {live === null ? "checking" : live ? "online" : "check status"}
            </Link>

            {!onChatRoute && (
              <button
                type="button"
                className="shell-ask"
                onClick={() => setChat((v) => !v)}
                aria-pressed={chatOpen}
                aria-controls="shell-chat"
                aria-label={chatOpen ? "Close Ask ATLAS" : "Ask ATLAS"}
              >
                {chatOpen ? "Close" : "Ask ATLAS"}
                <span className="shell-ask-orb" aria-hidden="true">
                  <IconSparkle />
                </span>
              </button>
            )}
            {!onChatRoute && (
              <Link href="/" className="shell-ask shell-ask--phone" aria-label="Ask ATLAS">
                Ask
                <span className="shell-ask-orb" aria-hidden="true">
                  <IconSparkle />
                </span>
              </Link>
            )}

            <button
              type="button"
              onClick={signOut}
              className="shell-icon-btn shell-icon-btn--desktop"
              title="Sign out"
              aria-label="Sign out"
            >
              <IconLogout />
            </button>
            <button
              type="button"
              onClick={openDrawer}
              className="shell-icon-btn shell-icon-btn--phone"
              aria-label="Open menu"
              aria-expanded={drawer}
            >
              <IconMenu />
            </button>
          </div>
        </div>
      </header>

      {/* ── Phone menu sheet ── */}
      {drawer && (
        <>
          <button
            type="button"
            className="shell-scrim"
            aria-label="Close menu"
            onClick={() => setDrawer(false)}
          />
          <div
            ref={drawerRef}
            className="shell-drawer"
            role="dialog"
            aria-label="Menu"
            aria-modal="true"
          >
            <div className="shell-drawer-head">
              <span className="shell-brand" style={{ padding: 0 }}>
                <Wordmark live={live} />
              </span>
              <button
                type="button"
                onClick={() => setDrawer(false)}
                className="shell-icon-btn"
                aria-label="Close menu"
              >
                <IconX />
              </button>
            </div>
            <nav className="shell-nav">
              <NavList
                pathname={pathname}
                onNavigate={() => setDrawer(false)}
                onSearch={openSearch}
              />
            </nav>
            <div className="shell-foot">
              <ThemeControls compact />
              <div className="shell-meta">
                <span>ATLAS v0.9 — self-maintained</span>
                <button
                  type="button"
                  onClick={signOut}
                  className="shell-icon-btn"
                  aria-label="Sign out"
                >
                  <IconLogout />
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* ── Body: the page, and Ask ATLAS beside it ── */}
      <div className="shell-body">
        <main className="shell-main">
          <div
            className={
              isRebuilt(pathname) ? "route-well" : "route-well route-well--legacy"
            }
          >
            {children}
          </div>
        </main>

        {chatOpen && (
          <aside id="shell-chat" className="shell-chat" aria-label="Ask ATLAS">
            <div className="shell-chat-head">
              <div className="shell-chat-who">
                <Mark live={live} />
                <div>
                  <b>ATLAS</b>
                  <small>{live === null ? "checking…" : live ? "Claude · online" : "brain unreachable · check status"}</small>
                </div>
              </div>
              <div className="shell-chat-actions">
                <Link
                  href="/"
                  className="shell-icon-btn"
                  title="Open the full chat"
                  aria-label="Open the full chat"
                  onClick={() => setChat(false)}
                >
                  <IconArrowUpRight />
                </Link>
                <button
                  type="button"
                  className="shell-icon-btn"
                  onClick={() => setChat(false)}
                  aria-label="Close Ask ATLAS"
                >
                  <IconX />
                </button>
              </div>
            </div>
            <div className="shell-chat-body">
              <AtlasChat compact />
            </div>
          </aside>
        )}
      </div>

      {/* ── Phone tabs ── */}
      <nav className="shell-tabs" aria-label="Sections">
        {MOBILE_TABS.map((entry) => {
          const Icon = ICONS[entry.href] ?? IconChat;
          return (
            <Link
              key={entry.href}
              href={entry.href}
              className="shell-tab"
              data-active={topLevelFor(pathname) === entry.href ? "true" : undefined}
            >
              <Icon />
              <span>{entry.label}</span>
            </Link>
          );
        })}
        <button
          type="button"
          onClick={openDrawer}
          className="shell-tab"
          aria-label="More"
          aria-expanded={drawer}
        >
          <IconMenu />
          <span>More</span>
        </button>
      </nav>

      {search && <SearchPalette open={search} onClose={closeSearch} />}
    </div>
  );
}
