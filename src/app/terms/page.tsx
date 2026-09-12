import Link from "next/link";

/** a.122 - the public terms page Google's Auth Platform requires alongside /privacy. */
export const metadata = { title: "Terms · ATLAS" };

export default function Terms() {
  return (
    <main
      className="min-h-dvh px-5 py-12"
      style={{ background: "var(--surface-1, #0a0e14)", color: "var(--ink, #e9eff5)" }}
    >
      <article className="mx-auto max-w-2xl text-[15px] leading-relaxed text-zinc-300">
        <p className="text-sm font-medium uppercase tracking-[0.14em] text-zinc-500">ATLAS</p>
        <h1 className="chat-greet mt-2 text-3xl text-zinc-100">Terms of service</h1>
        <p className="mt-1 text-sm text-zinc-500">Last updated September 8, 2026</p>

        <p className="mt-8">
          ATLAS is a private, single-user personal assistant operated by its owner for their own
          use. It is not a product or a service offered to anyone else, and no one else is granted
          access to it.
        </p>
        <p className="mt-4">
          The software is provided as is, without warranty of any kind. The operator is
          responsible for the accounts they connect to it and for the instructions they give it.
        </p>
        <p className="mt-4">
          Use of Google account data is governed by the{" "}
          <Link className="underline decoration-zinc-600 underline-offset-2 hover:text-zinc-100" href="/privacy">
            privacy policy
          </Link>
          .
        </p>

        <p className="mt-10 text-sm text-zinc-500">
          <Link className="hover:text-zinc-300" href="/">Back to ATLAS</Link>
        </p>
      </article>
    </main>
  );
}
