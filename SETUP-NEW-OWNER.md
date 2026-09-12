# Setting up your own ATLAS

Time: about 45 minutes the first time. Cost: the free tiers of GitHub, Vercel and Neon cover
hosting; you pay Anthropic and OpenAI for what you use (a few dollars a month for normal chat,
more if you talk by voice a lot).

You will end with ATLAS running at your own web address, locked with your own passcode, greeting
you by your own name, with the Voice tab ready to talk.

---

## 1. Accounts you need (create these first)

| Account | Why | Where |
|---|---|---|
| GitHub | holds your copy of the code; Vercel deploys from it | github.com |
| Vercel | hosts the app (free Hobby plan is fine) | vercel.com |
| Neon | the Postgres database (free tier is fine) | neon.tech |
| Anthropic | Claude, the primary brain | console.anthropic.com → API keys |
| OpenAI | realtime voice, dictation and text-to-speech | platform.openai.com → API keys |
| ElevenLabs (optional) | the alternative voice engine | elevenlabs.io |
| Google Cloud (optional) | Gmail and Calendar inside ATLAS | console.cloud.google.com |

Put a small prepaid balance on Anthropic and OpenAI (for example $10 each) so voice works on day one.

## 2. Put the code in your GitHub

1. Unzip this folder somewhere on your computer.
2. On github.com click **New repository**, name it `atlas`, keep it **Private**, create it empty.
3. In a terminal inside the unzipped folder:

```
git init
git add .
git commit -m "ATLAS - initial import"
git branch -M main
git remote add origin https://github.com/YOUR-GITHUB-USER/atlas.git
git push -u origin main
```

(Replace `YOUR-GITHUB-USER` with your GitHub username. If you don't have git installed: git-scm.com.)

## 3. Create the database

1. neon.tech → **New project** → name it `atlas`, pick the region nearest you.
2. Copy the **connection string** (starts with `postgresql://`). Keep it for step 5.

## 4. Deploy to Vercel

1. vercel.com → **Add New… → Project** → import your `atlas` repository.
2. Framework preset: Next.js (detected automatically). Leave build settings as they are.
3. Before clicking Deploy, open **Environment Variables** and add the ones in step 5.
4. Click **Deploy**. The first build takes 2–4 minutes.

## 5. Environment variables (the minimum)

Add these in Vercel → Project → Settings → Environment Variables (all environments):

| Name | Value |
|---|---|
| `DATABASE_URL` | the Neon connection string from step 3 |
| `ATLAS_PASSCODE` | a passcode you choose; this locks the site |
| `ATLAS_SESSION_SECRET` | any long random string (40+ characters) |
| `ANTHROPIC_API_KEY` | from console.anthropic.com |
| `OPENAI_API_KEY` | from platform.openai.com |
| `NEXT_PUBLIC_OWNER_NAME` | your first name (how ATLAS greets you) |
| `OWNER_NAME` | same as above |
| `NEXT_PUBLIC_VOICE_ENGINE` | `rt` (OpenAI realtime, the smoothest engine) |
| `CRON_SECRET` | any long random string; protects the scheduled jobs |

Optional now, easy later: `ELEVENLABS_API_KEY` + `ELEVENLABS_AGENT_ID` (alternative voice),
`GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` + `GOOGLE_REDIRECT_BASE` (Gmail and Calendar),
`NEXT_PUBLIC_OWNER_PERSONAL_EMAIL` and `NEXT_PUBLIC_OWNER_WORK_EMAIL` (label your Google accounts),
`GITHUB_TOKEN` + `GITHUB_REPO` (lets ATLAS read and edit its own code), `VERCEL_TOKEN` +
`VERCEL_PROJECT_ID` (lets ATLAS see its own deploys). Every variable is described in `.env.example`.

After adding variables, trigger a redeploy (Deployments → ⋯ → Redeploy) so they take effect.

## 6. Create the tables

The database starts empty. From the unzipped folder on your computer, with Node.js 20+ installed
(nodejs.org), in PowerShell:

```
npm ci
$env:DATABASE_URL = "postgresql://...your Neon connection string..."
npx drizzle-kit push --force
npx tsx scripts/apply-sql.ts drizzle/0004_embeddings.sql
```

The first command installs the tools, the second points them at your database, the third creates
every table, and the fourth adds the memory-search extension. (In the classic Command Prompt, set
the variable with `set DATABASE_URL=...` instead.) Skip `src/db/seed.ts`: it only inserts example
memories, and you want ATLAS to start blank.

## 7. First sign-in

1. Open your Vercel URL (something like `https://atlas-xxxx.vercel.app`).
2. Enter the passcode you set.
3. Go to **Settings** and check the connection cards: Claude and OpenAI should show as connected.
4. Open the **Voice** tab. Click **Start talking**, allow the microphone, and say hello. Switch
   **Wake word** on to start calls by saying "Hey ATLAS" (works in Chrome and Edge).
5. Tell ATLAS about yourself in Chat. Everything it should remember goes into its memory; there is
   also `QUESTIONNAIRE.template.md` you can fill in and import with `npx tsx src/db/ingest-questionnaire.ts`.

## 8. Make it yours

- **Timezone**: the default is US Central time. Change `CENTRAL_TZ` in `src/lib/dates.ts` to your
  IANA zone (for example `America/New_York`), search the code for `US/Central` and `Central` in UI
  strings and adjust those too, then commit and push; Vercel redeploys automatically.
- **Name and greeting**: `OWNER_NAME` / `NEXT_PUBLIC_OWNER_NAME` in Vercel.
- **The heartbeat job**: `.github/workflows/heartbeat.yml` pings `https://your-atlas.vercel.app`; put
  your real URL there (and add `CRON_SECRET` as a GitHub Actions secret) or delete the file.
- **Install on your phone**: open the site in Safari or Chrome and "Add to Home Screen"; it is a PWA.
- **The PC helper** (optional): `helper/README.md` explains how to let ATLAS open files and run
  approved commands on your Windows machine.

## 9. If something is wrong

- Build fails on Vercel: read the log; almost always a missing required variable (`DATABASE_URL`,
  `ATLAS_PASSCODE`, `ANTHROPIC_API_KEY`).
- "Not connected" in Settings: the key is missing, has no balance, or was pasted with a space.
- Voice won't start: allow the microphone in the browser; check the OpenAI balance; try
  Settings → Voice → engine.
- Run the tests locally to be sure the code is healthy: `npm test` (about a minute).

This copy was prepared without any of the previous owner's data, accounts, history or credentials.
Anything ATLAS "knows" from here on, it learned from you.
