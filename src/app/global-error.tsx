"use client";

/**
 * Last-resort boundary for a throw in the root layout itself (which the route
 * error.tsx cannot catch). Must render its own <html>/<body>. Deliberately
 * dependency-free and inline-styled so it works even if the app's CSS/theme
 * failed to load.
 */
export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#080707",
          color: "#f3eeea",
          fontFamily: "system-ui, -apple-system, sans-serif",
        }}
      >
        <div style={{ maxWidth: 420, textAlign: "center", padding: "0 1rem" }}>
          <h1 style={{ fontSize: "1.5rem", marginBottom: "0.5rem" }}>
            ATLAS hit an unexpected error.
          </h1>
          <p style={{ color: "#9e938f", lineHeight: 1.6, marginBottom: "1.25rem" }}>
            Reloading usually clears it.
          </p>
          <button
            onClick={reset}
            style={{
              background: "#217ffd",
              color: "#fff",
              border: "none",
              borderRadius: 12,
              padding: "0.5rem 1rem",
              fontSize: "0.9rem",
              cursor: "pointer",
            }}
          >
            Reload
          </button>
        </div>
      </body>
    </html>
  );
}
