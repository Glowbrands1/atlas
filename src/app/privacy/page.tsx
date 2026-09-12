import Link from "next/link";

/**
 * a.122 - the public privacy policy. Google's Auth Platform will not move an
 * external app that asks for Gmail scopes out of "Testing" without a privacy
 * policy link and a terms link, and Testing mode expires every refresh token
 * after seven days - which is why the Owner's personal calendar stopped
 * syncing exactly a week after it was connected. Public (allowlisted in
 * proxy.ts by exact path), no session, no data.
 */
export const metadata = { title: "Privacy · ATLAS" };

export default function Privacy() {
  return (
    <main
      className="min-h-dvh px-5 py-12"
      style={{ background: "var(--surface-1, #0a0e14)", color: "var(--ink, #e9eff5)" }}
    >
      <article className="mx-auto max-w-2xl text-[15px] leading-relaxed text-zinc-300">
        <p className="text-sm font-medium uppercase tracking-[0.14em] text-zinc-500">ATLAS</p>
        <h1 className="chat-greet mt-2 text-3xl text-zinc-100">Privacy policy</h1>
        <p className="mt-1 text-sm text-zinc-500">Last updated September 8, 2026</p>

        <h2 className="mt-8 text-lg font-semibold text-zinc-100">What ATLAS is</h2>
        <p className="mt-2">
          ATLAS is a personal AI assistant operated by its owner for their own use. It has
          one user: its owner. It is not offered to the public, has no customers, and collects nothing
          from visitors to this page.
        </p>

        <h2 className="mt-8 text-lg font-semibold text-zinc-100">What it stores</h2>
        <p className="mt-2">
          Conversations with the assistant, notes it is told to remember, a to-do list, project
          notes, and a copy of calendar events and email headers synced from the operator&apos;s own
          Google account. Everything lives in a database the operator controls. Nothing is sold,
          shared, rented, or used for advertising.
        </p>

        <h2 className="mt-8 text-lg font-semibold text-zinc-100">Google user data</h2>
        <p className="mt-2">
          With the operator&apos;s explicit consent, ATLAS uses the Google Calendar and Gmail APIs to
          read their calendars, read their mail, and send mail they ask it to send, from their own account
          only. This data is used solely to answer them and build their daily brief. ATLAS&apos;s use of
          information received from Google APIs adheres to the{" "}
          <a
            className="underline decoration-zinc-600 underline-offset-2 hover:text-zinc-100"
            href="https://developers.google.com/terms/api-services-user-data-policy"
          >
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements. Google data is never transferred to third
          parties except as needed to provide the assistant&apos;s replies (see below), never used
          to train models, and never read by a human other than the operator.
        </p>

        <h2 className="mt-8 text-lg font-semibold text-zinc-100">AI providers</h2>
        <p className="mt-2">
          To generate replies, the text of a request and the context it needs (which can include
          calendar or email content) is sent to AI model providers such as Anthropic and OpenAI
          under their API terms, which do not permit training on that data.
        </p>

        <h2 className="mt-8 text-lg font-semibold text-zinc-100">Deleting data</h2>
        <p className="mt-2">
          The operator can disconnect Google at any time in Settings → Integrations, which deletes
          the stored credential, or revoke access at{" "}
          <a
            className="underline decoration-zinc-600 underline-offset-2 hover:text-zinc-100"
            href="https://myaccount.google.com/permissions"
          >
            myaccount.google.com/permissions
          </a>
          . Synced calendar and mail data can be removed from the database on request.
        </p>

        <h2 className="mt-8 text-lg font-semibold text-zinc-100">Contact</h2>
        <p className="mt-2">
          Questions about this policy: <span className="text-zinc-100">the site owner</span>.
        </p>

        <p className="mt-10 text-sm text-zinc-500">
          <Link className="hover:text-zinc-300" href="/terms">Terms of service</Link>
          {" · "}
          <Link className="hover:text-zinc-300" href="/">Back to ATLAS</Link>
        </p>
      </article>
    </main>
  );
}
