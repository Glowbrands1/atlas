"use client";

/**
 * Error boundary for the hub routes. Before this, a render-time throw (e.g. an
 * API returning an unexpected shape) unmounted the tree to Next's raw, unstyled
 * production error page with no way back. This catches it inside the shell and
 * offers a retry, so one bad response can't white-screen the app.
 */
export default function HubError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex h-full items-center justify-center px-4">
      <div className="max-w-md text-center">
        <p className="text-sm font-medium uppercase tracking-[0.14em] text-zinc-500">
          Something went sideways
        </p>
        <h1
          className="chat-greet mt-2 text-3xl"
        >
          This page hit a snag.
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-zinc-400">
          ATLAS is fine — this one view failed to render. Try again, and if it
          keeps happening, tell ATLAS in chat and she can look into it.
        </p>
        <div className="mt-5 flex items-center justify-center gap-3">
          <button
            onClick={reset}
            className="rounded-full bg-emerald-400 px-4 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-300"
          >
            Try again
          </button>
          <a
            href="/"
            className="rounded-xl px-4 py-2 text-sm text-zinc-300 transition hover:text-zinc-100"
          >
            Back to chat
          </a>
        </div>
      </div>
    </div>
  );
}
