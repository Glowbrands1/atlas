<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Signing in to the live app (read this before you curl /api/login)

Owner gets a push, a text and an email whenever a **new person** signs in to
ATLAS. You are not a new person, and a.117 made that distinction real — but
only if you say so.

**Every automated call to `POST /api/login` must carry the automation header:**

```
x-atlas-automation: <ATLAS_AUTOMATION_SECRET, or CRON_SECRET if that is unset>
```

Read the value from `.env.local`. Never hardcode it, never print it, never put
it in a commit.

With the header, your sign-in is recorded as `login-automation` and stays
visible on Settings → Security — it is logged, just not alerted. Without it,
you will wake them at 2 a.m. to tell them about yourself. `scripts/smoke-test.ps1`
already does this correctly; copy what it does.

One thing the header does **not** buy: a correct passcode arriving right after
real wrong ones still alerts, automation or not. That is deliberate. Do not try
to route around it.
