/** Inline icon set — 24px grid, stroke-based, consistent 1.7 weight. */

interface IconProps {
  className?: string;
}

function base(className?: string) {
  return {
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.7,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className: className ?? "h-5 w-5",
    "aria-hidden": true,
  };
}

/** System map: a node with three children — the shape of the /system page. */
export const IconSystem = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <rect x="3" y="9.5" width="5" height="5" rx="1.4" />
    <rect x="16" y="3.5" width="5" height="5" rx="1.4" />
    <rect x="16" y="15.5" width="5" height="5" rx="1.4" />
    <path d="M8 12h3.5M11.5 12V6.5a0 0 0 0 1 0 0H16M11.5 12v5.5a0 0 0 0 0 0 0H16" />
  </svg>
);

export const IconChat = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M21 12a8.5 8.5 0 0 1-8.5 8.5c-1.2 0-2.4-.25-3.4-.7L4 21l1.2-4.1A8.5 8.5 0 1 1 21 12Z" />
  </svg>
);

export const IconSun = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2.5M12 19.5V22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M2 12h2.5M19.5 12H22M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" />
  </svg>
);

export const IconCalendar = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <rect x="3.5" y="5" width="17" height="16" rx="2.5" />
    <path d="M3.5 9.5h17M8 2.8V6M16 2.8V6" />
  </svg>
);

export const IconFolder = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3.6c.6 0 1.2.25 1.7.7l1 1c.2.2.5.3.8.3H18a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5v-9Z" />
  </svg>
);

export const IconInbox = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M3.5 13.5 6 5.8A1.5 1.5 0 0 1 7.4 5h9.2a1.5 1.5 0 0 1 1.4.8l2.5 7.7" />
    <path d="M3.5 13.5V17A2 2 0 0 0 5.5 19h13a2 2 0 0 0 2-2v-3.5h-5.2a2.8 2.8 0 0 1-5.6 0H3.5Z" />
  </svg>
);

export const IconBrain = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M9.5 4A2.7 2.7 0 0 0 6.8 6.7c-1.6.3-2.8 1.7-2.8 3.4 0 .9.35 1.8.9 2.4A3.4 3.4 0 0 0 7 18.6c.4 1 1.4 1.6 2.5 1.6 1.5 0 2.5-1.2 2.5-2.7V6.7C12 5.2 11 4 9.5 4Z" />
    <path d="M14.5 4a2.7 2.7 0 0 1 2.7 2.7c1.6.3 2.8 1.7 2.8 3.4 0 .9-.35 1.8-.9 2.4a3.4 3.4 0 0 1-2.1 6.1c-.4 1-1.4 1.6-2.5 1.6-1.5 0-2.5-1.2-2.5-2.7V6.7C12 5.2 13 4 14.5 4Z" />
  </svg>
);

export const IconPulse = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M7 12h2l1.5-3.5 3 7L15 12h2" />
  </svg>
);

export const IconGear = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <circle cx="12" cy="12" r="3.2" />
    <path d="M19 12c0-.5.5-1.1 1-1.4-.15-.7-.4-1.4-.75-2-.6.1-1.3 0-1.7-.4-.4-.4-.5-1.1-.4-1.7-.6-.35-1.3-.6-2-.75-.3.5-.9 1-1.4 1h-1.5c-.5 0-1.1-.5-1.4-1-.7.15-1.4.4-2 .75.1.6 0 1.3-.4 1.7-.4.4-1.1.5-1.7.4-.35.6-.6 1.3-.75 2 .5.3 1 .9 1 1.4v1.5c0 .5-.5 1.1-1 1.4.15.7.4 1.4.75 2 .6-.1 1.3 0 1.7.4.4.4.5 1.1.4 1.7.6.35 1.3.6 2 .75.3-.5.9-1 1.4-1h1.5c.5 0 1.1.5 1.4 1 .7-.15 1.4-.4 2-.75-.1-.6 0-1.3.4-1.7.4-.4 1.1-.5 1.7-.4.35-.6.6-1.3.75-2-.5-.3-1-.9-1-1.4V12Z" />
  </svg>
);

export const IconSend = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M20 4 3.8 10.2c-.9.35-.85 1.6.05 1.9l6.15 2 2 6.1c.3.9 1.55.95 1.9.05L20 4Z" />
    <path d="M20 4l-10 10.2" />
  </svg>
);

export const IconPlus = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const IconMenu = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </svg>
);

export const IconX = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);

export const IconHistory = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M4 12a8 8 0 1 0 2.3-5.6L4 8.5" />
    <path d="M4 4v4.5h4.5" />
    <path d="M12 8v4.5l3 1.8" />
  </svg>
);

export const IconChevronLeft = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="m14.5 6-6 6 6 6" />
  </svg>
);

export const IconChevronRight = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="m9.5 6 6 6-6 6" />
  </svg>
);

export const IconMail = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" />
    <path d="m4.5 7.5 7.5 5.5 7.5-5.5" />
  </svg>
);

export const IconPhone = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <rect x="7" y="3" width="10" height="18" rx="2.5" />
    <path d="M10.5 18h3" />
  </svg>
);

export const IconSparkle = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M12 3.5c.7 3.9 2.6 5.8 6.5 6.5-3.9.7-5.8 2.6-6.5 6.5-.7-3.9-2.6-5.8-6.5-6.5 3.9-.7 5.8-2.6 6.5-6.5Z" />
    <path d="M18.5 15.5c.35 1.95 1.3 2.9 3 3.25-1.7.35-2.65 1.3-3 3.25-.35-1.95-1.3-2.9-3-3.25 1.7-.35 2.65-1.3 3-3.25Z" />
  </svg>
);

export const IconCheck = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </svg>
);

export const IconArrowUpRight = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M7 17 17 7M9 7h8v8" />
  </svg>
);

export const IconLink = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M10 14a4.2 4.2 0 0 0 6 0l3-3a4.24 4.24 0 0 0-6-6l-1.5 1.5" />
    <path d="M14 10a4.2 4.2 0 0 0-6 0l-3 3a4.24 4.24 0 0 0 6 6l1.5-1.5" />
  </svg>
);

export const IconTrash = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M4.5 7h15M9.5 7V5a1.5 1.5 0 0 1 1.5-1.5h2A1.5 1.5 0 0 1 14.5 5v2M6.5 7l.8 12a1.8 1.8 0 0 0 1.8 1.7h5.8a1.8 1.8 0 0 0 1.8-1.7l.8-12" />
  </svg>
);

export const IconLedger = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M5 4.5h11a2 2 0 0 1 2 2v13H7a2 2 0 0 1-2-2v-13Z" />
    <path d="M5 17a2 2 0 0 1 2-2h11" />
    <path d="M9 8.5h5M9 11.5h3" />
  </svg>
);

/** Skill Forge: a hammer over an anvil — ATLAS shaping the next skill. */
export const IconForge = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M14.5 3.5 20 9l-2.2 2.2a1.6 1.6 0 0 1-2.3 0l-3.2-3.2a1.6 1.6 0 0 1 0-2.3L14.5 3.5Z" />
    <path d="m13.4 9.1-8.2 8.2" />
    <path d="M4 20.5h9M6 20.5v-2a2 2 0 0 1-2-2h7" />
  </svg>
);

export const IconEye = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12Z" />
    <circle cx="12" cy="12" r="2.7" />
  </svg>
);

export const IconCouncil = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <circle cx="12" cy="5.5" r="2.3" />
    <circle cx="5.5" cy="17" r="2.3" />
    <circle cx="18.5" cy="17" r="2.3" />
    <path d="M10.4 7.4 7 14.9M13.6 7.4 17 14.9M7.9 17h8.2" />
  </svg>
);

export const IconRefresh = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M20 12a8 8 0 1 1-2.3-5.6L20 8.5" />
    <path d="M20 4v4.5h-4.5" />
  </svg>
);

export const IconLogout = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4" />
    <path d="M10 8l-4 4 4 4M6 12h11" />
  </svg>
);

export const IconMic = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3M8.5 21h7" />
  </svg>
);

export const IconGhost = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M12 3a7 7 0 0 0-7 7v10l2.5-2 2.25 2L12 18l2.25 2 2.25-2L19 20V10a7 7 0 0 0-7-7Z" />
    <circle cx="9.5" cy="11" r="0.6" fill="currentColor" />
    <circle cx="14.5" cy="11" r="0.6" fill="currentColor" />
  </svg>
);

/** Status page: a pulse line with an antenna dot - a site answering. */
export const IconSignal = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <path d="M3 13h3l2-5 3 9 2.5-7 1.5 3h6" />
    <circle cx="19" cy="6" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);

/** a.86: search everything. */
export const IconSearch = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M16 16l4.5 4.5" />
  </svg>
);

/** Finances: a stack of coins seen edge-on — money, at rest, not a currency sign. */
export const IconCoins = ({ className }: IconProps) => (
  <svg {...base(className)}>
    <ellipse cx="12" cy="6.5" rx="7" ry="2.8" />
    <path d="M5 6.5v5c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8v-5" />
    <path d="M5 11.5v5c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8v-5" />
  </svg>
);
