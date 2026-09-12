import Link from "next/link";

/**
 * Branded 404. Without this, an unknown URL got Next's default unstyled page.
 */
export default function NotFound() {
  return (
    <main
      className="flex min-h-dvh items-center justify-center px-4"
      style={{ background: "var(--surface-1, #0a0e14)", color: "var(--ink, #e9eff5)" }}
    >
      <div className="max-w-md text-center">
        <p className="text-sm font-medium uppercase tracking-[0.14em] text-zinc-500">
          404
        </p>
        <h1 className="chat-greet mt-2 text-4xl">
          Nothing here.
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-zinc-400">
          That page doesn&apos;t exist in ATLAS.
        </p>
        <Link
          href="/"
          className="mt-5 inline-block rounded-full bg-emerald-400 px-4 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-300"
        >
          Back to chat
        </Link>
      </div>
    </main>
  );
}
