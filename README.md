# ATLAS

A single-user personal AI hub: chat, a Voice tab with a living face, today's brief, calendar and
mail, projects, a decision ledger, finances, an AI "council", and long-term memory. Next.js on
Vercel, Postgres on Neon, Claude as the primary brain, OpenAI for realtime voice.

This copy is a clean handover: no history, no credentials, no previous owner's data. Everything
personal comes from environment variables and from what you tell ATLAS once it is running.

**Start with `SETUP-NEW-OWNER.md`.** It walks through the accounts, the deploy and the first sign-in
in about 45 minutes.

## Layout

- `src/app/(hub)/` - the pages (Chat at `/`, `/voice`, `/today`, `/projects`, `/ledger`, `/finances`, `/learning`, `/settings`)
- `src/lib/` - the brain: tools, memory, retrieval, voice engines (`realtime.ts`, `agents.ts`), env spec (`env.ts`)
- `src/db/` - Drizzle schema and migrations
- `scripts/` - provisioning and maintenance scripts (PowerShell and Node)
- `helper/` - the optional PC helper that lets ATLAS act on a Windows machine
- `AGENTS.md` - working notes for AI coding assistants on this repo

## Everyday commands

```
npm ci            # install
npm test          # the full test suite (vitest)
npm run typecheck # tsc --noEmit
npm run dev       # local dev server (needs DATABASE_URL and ANTHROPIC_API_KEY in .env.local)
```

No credential lives in this repo. See `.env.example` for every variable ATLAS reads.
