"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "./ui";
import { SETTINGS_GROUP, TODAY_GROUP, WORK_GROUP } from "@/lib/nav";

/**
 * a.87 - the row of tabs at the top of every page that lives under a group
 * (Settings · System · Status · Memory · Automations; Today · Calendar ·
 * Messages; Ledger · Watch · Forge). The pages kept their routes; this is how
 * you move between them now that only the parent is in the top bar.
 *
 * s07: drawn as a hairline tab row (the Hub B look) from the token layer
 * rather than pill chips in literal Tailwind colours, so it reads the same on
 * every route including the rebuilt ones. A plain nav with aria-current,
 * scrollable on the phone. Styles live in styles/hub.css.
 */
const GROUPS = {
  settings: { entries: SETTINGS_GROUP, label: "Settings sections" },
  today: { entries: TODAY_GROUP, label: "Today sections" },
  work: { entries: WORK_GROUP, label: "Work sections" },
} as const;

export default function SubNav({
  group = "settings",
  className,
}: {
  group?: keyof typeof GROUPS;
  className?: string;
}) {
  const pathname = usePathname();
  const { entries, label } = GROUPS[group];
  return (
    <nav aria-label={label} className={cn("subnav animate-in", className)}>
      {entries.map((e) => {
        const active = pathname === e.href;
        return (
          <Link
            key={e.href}
            href={e.href}
            title={e.hint}
            aria-current={active ? "page" : undefined}
            className="subnav-link"
          >
            {e.label}
          </Link>
        );
      })}
    </nav>
  );
}
