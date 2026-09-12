import { OWNER_POSSESSIVE } from "@/lib/owner";
import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Literata, Manrope } from "next/font/google";
import { THEME_BOOT_SCRIPT } from "@/lib/theme";
// Order is load-bearing and is documented in styles/app.css:
//   globals.css  the Ember sheet + Tailwind, for pages not yet rebuilt
//   tokens.css   the role layer every rebuilt surface is drawn from
//   app.css      the joins tokens.css cannot make (fonts, color-scheme)
//   shell.css    the chrome
//   hub.css      the page grammar: bands, bento, sub-nav, login
//   voice.css    the voice orb and dock, which ride ON the chrome and so
//                have to be able to win over it
import "./globals.css";
import "../styles/tokens.css";
import "../styles/app.css";
import "../styles/shell.css";
import "../styles/hub.css";
import "../styles/voice.css";
import "../styles/finances.css";
import "../styles/settings.css";

// s07 — the Hub B restyle. Manrope is the interface face: a variable font
// whose 300 weight carries the big light band headlines and whose 400–600
// carry body and labels, so one file does the whole scale. It replaced Geist.
const appSans = Manrope({
  variable: "--font-app-sans",
  subsets: ["latin"],
  display: "swap",
});

// JetBrains Mono carries the eyebrows, the tabular figures and anything that
// must be copied exactly. It replaced Geist Mono.
const appMono = JetBrains_Mono({
  variable: "--font-app-mono",
  subsets: ["latin"],
  display: "swap",
});

// The READING serif — --font-serif, .prose, anything longform. Literata
// stays: its hairline clears 1.0 CSS px, it carries a real opsz axis, and it
// has tabular figures. Instrument Serif is gone; no headline is a serif now.
const readingSerif = Literata({
  variable: "--font-reading-serif",
  subsets: ["latin"],
  axes: ["opsz"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "A.T.L.A.S.",
  description: `Autonomous Task & Life Administration System — ${OWNER_POSSESSIVE} personal hub, run by ATLAS.`,
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "A.T.L.A.S.", statusBarStyle: "black-translucent" },
  icons: {
    icon: "/icon.svg",
    apple: "/apple-touch-icon.png",
  },
};

export const viewport: Viewport = {
  // The installed app's status bar has to match the chrome behind it. Dark
  // is the designed default (tokens.css), so the dark value is the one that
  // matters; the light value is for an explicit light choice. These are
  // --surface-2 resolved to hex, because a manifest colour cannot read a
  // custom property.
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#0c1117" },
    { media: "(prefers-color-scheme: dark)", color: "#0c1117" },
  ],
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${appSans.variable} ${appMono.variable} ${readingSerif.variable} h-full antialiased`}
    >
      <head>
        {/* Pre-paint, before the first frame. Without it a cold load paints
            the OS theme and then swaps — and --contrast changes every ink
            step, so the swap is a page of unreadable text, briefly. The
            script text lives in src/lib/theme.ts so the inline copy and the
            React toggle cannot drift; a test executes this exact string. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
