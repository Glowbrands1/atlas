// Single source of truth for the client build stamps. a.27 switched
// vad_score on at the ElevenLabs agent, which is what actually stopped the
// dead-line watchdog killing healthy calls: the wire used to carry nothing
// but ping while the Owner was talking. a.28 took the hang-up off that branch as
// well, and a.29 corrects the record on how the heartbeat was measured.
// a.30 stores what is said aloud: voice conversations land in the same
// tables as typed chat, and rt input transcription is switched on at the
// session mint - before this it emitted no user transcript at all.
// a.31 is a.30 part three: pause. Hybrid hold-then-drop - the connection
// is kept for two minutes so resume is instant, then dropped and rebuilt
// with a spoken recap, and the Owner is never told which side of that line they
// was on. The mute watchdog is cleared on pause and the whole watchdog
// tick is gated on !paused, which is the regression this feature was most
// likely to ship.
// a.32 fixes what the first human pause test exposed: audio that arrived
// while held was DROPPED, so a reply in flight at the tap was destroyed -
// she believed she had said it, the Owner never heard it, and the resumed call
// sat silent. It is now buffered, bounded to ~15s, replayed on resume and
// binned when the call goes cold. rt is unchanged and still lossy here:
// its audio is a live MediaStream, so there are no chunks to hold.
// a.33 is money, not code: there is no ElevenLabs overage. Auto Top Up is OFF
// on this account, so she goes SILENT at zero credits rather than spilling into
// a bill. The rate was also carrying $0.08/min with no date against it while the
// plan-comparison table on the Owner’s own subscription page says $0.18 for Creator;
// both are now recorded with their source and the date they were read.
// a.34 is the mobile pass (queue item 8), done by measurement rather than by
// eye: every interactive element in the app was measured in a live browser and
// 57 of 103 came back under 44px. The ones that matter are fixed now - the
// end-call x (was 26px, and the queue asked for that decision to be made
// consciously rather than inherited), send, mic, and both controls that exist
// ONLY on mobile and were the smallest things on the screen. The composer now
// clears the iPhone home indicator, and the conversation delete button is
// reachable on a device with no hover at all.
// a.35 finishes what a.34 measured. Two buttons in the whole app had no
// accessible name at all - a screen reader announced them as nothing - and
// one of them was Sign out, at 16 by 16 pixels. The other starts a temporary
// chat that leaves no history and no memories, which is not a thing to leave
// unlabelled either. Both now have names and 44px targets.
// Bump BOTH together with package.json "version" every release (the triplet).
// a.36 sized the three mobile-only controls the a.34/a.35 sweep never saw. The
// drawer is only in the DOM while it is open, so measuring the app with it shut
// missed the hamburger, the close X, the ten drawer nav rows and a second Sign
// out button. Measured at a real mobile width with the drawer open, not inferred.
// a.37 is the first Content-Security-Policy ATLAS has ever carried, and it
// ships report-only on purpose. connect-src was read out of the source
// rather than guessed: every external API is called server-side except two -
// realtime.ts posts its WebRTC offer to api.openai.com, and agents.ts opens
// a socket to the signed wss://api.elevenlabs.io url that /api/agents/token
// mints at runtime, a host that appears nowhere in the repo. Get that second
// one wrong and she goes mute with nothing in the console anyone would read.
// The 401 and the login redirect were also the only two responses in the app
// that carried no security headers at all; they do now.
// a.38 teaches the deep check to ask the question it never asked. The headers
// gate tested frame, sniff, referrer and permissions policy and stopped, so it
// reported pass for every release ATLAS ever shipped without a CSP. It now fails
// on no policy at all, on a policy that does not constrain default/connect/
// script/frame-ancestors, and - at high severity - on a connect-src that has
// dropped api.openai.com or api.elevenlabs.io, because that is the change that
// takes her voice away without printing anything a person would go looking for.
// a.39 gives the CSP sink a memory. a.37 made /api/csp-report deliberately
// amnesiac - no database, no session, one console.warn - which was right for
// a report-only policy read from a desktop console with a live listener on it.
// It is the wrong shape for the promotion: once the policy is ENFORCED a
// violation is not a note, it is the thing that broke, and the call that will
// break it is made from an iPhone with no console attached. Vercel Hobby
// runtime logs are a live tail with no retrievable history, so that evidence
// evaporates within the hour. Violations are now recorded as distinct KINDS
// (upserted with a counter, capped, swept, and only for reports whose
// document-uri is actually ours) and readable at GET /api/csp-report behind
// the session. The policy itself is unchanged and still report-only.
// a.44 gives ATLAS a way to look at the Owner's other two sites. She had twenty-four
// tools and not one of them could fetch a URL, so the "Acme demo prep watch"
// standing prompt - which asks for a clean install in a Acme repo that does
// not exist on the PC - could never have run even with the helper online. The
// new site_health tool fetches acme.example.com or orion.example.com read-only and
// returns status, SHA-256, byte length, the security header set, the passkey
// strings and the status of every referenced asset. It needs no repo, no source
// tree and no PC helper, which is the whole point.
// a.45 makes a.40's usage numbers readable. Every reply has been persisting
// {input, cacheRead, cacheWrite, output} to messages.meta since a.40, while the
// conversation read route selected only id, role, content, provider and
// createdAt - so nothing could ever read them back. "One query away" was not
// true; there was no query at all. GET /api/conversations/[id] now returns meta.
// That is also what makes the 1-hour-cache question answerable by measurement:
// across the 59 most recent gaps between turns, 44 were under five minutes and
// already cache hits, 5 fell between five minutes and an hour, and 10 were over
// an hour and cold either way. A 1h TTL would convert five turns from a write to
// a hit while making every write 1.6x dearer - on that distribution it costs
// more than it saves. Queue item 27 stays parked, now on evidence.
// a.47 gives the council a Devil's Advocate. Claude chaired the debate,
// ruled when it had converged, and then wrote the synthesis - so until now
// no outside model ever saw the conclusion. One seat model, rotated by
// session and never the chair, now attacks the finished answer, and ATLAS
// answers it exactly once: accept and revise, reject with a reason, or
// defer with the test attached. concur is a real verdict and costs one
// call instead of two. The phase races a 15s wall clock (COUNCIL_DA_MS)
// and a revision is refused if it runs longer than 1.25x the original,
// because a critic that makes the answer longer has failed. Every failure
// path returns the original synthesis and stamps DA: not run - a challenge
// that silently did not run reads exactly like one that was survived.
// COUNCIL_DA=0 turns it off with no deploy. The synthesis now also carries
// the seat count and the round count, which is what makes the four-week
// concur-rate trial measurable at all.
// a.48 gives the Devil's Advocate call and the rebuttal separate budgets and
// strips the council transcript from the rebuttal. a.47 raced one 15s clock
// around both calls while the rebuttal alone cost 35-69s, so the objection
// path could never complete: three live rounds, zero rulings. A phase that
// overruns now stamps "DA: pending" instead of the false "DA: not run".
// a.49 widens the DA call budget to 10s. a.48 shipped 7s, under the slowest
// seat ever measured (mistral, 7.7s in s41), and the first live round after it
// reported that seat as "unavailable" - a healthy provider misread as a dead
// one, by a number this session chose. The skip note now carries the reason.
// a.50 gives ATLAS a test harness. vitest, a CI workflow on every branch, and
// 59 unit tests over the four places a bug is SILENT: prompt-cache breakpoint
// placement, the CSP directive list, pricing arithmetic and provider
// selection. The cache mechanics moved to src/lib/cache.ts and the CSP to
// src/lib/csp.ts so both could be asserted without an API key or the Next
// runtime; neither changed behaviour in the move. s42 is the argument for all
// of it - 15/15 gates passed twice on a release carrying a high-impact defect,
// because no gate executed the path the defect was in.
// a.51 stops a turn from going missing. getProvider() used to pick one brain
// and call it bare: a 429 propagated to a 500 while five live providers sat
// idle, and because the user message is written at step 1 and the brain is
// called at step 4, the failure left an ORPHANED message with no reply. Now:
// retry on transient failures only (a quota 429 is a fact, not weather),
// failover down the chain, and - if every brain refuses - an assistant reply
// that says so, so the conversation is never left half-written. 31 tests.
// a.52 stops the cookie from BEING the passcode. It used to carry
// base64("atlas:" + ATLAS_PASSCODE): reversible, identical for every session, no
// expiry, no revocation, 30-day lifetime. Now it is v1.<random id>.<expiry>
// .<HMAC>, verified in the edge gate with no database in the request path.
// The old shape is still accepted until ATLAS_LEGACY_SESSION=off, because
// rejecting it on merge would have signed the Owner out mid-session with no
// warning. Also: the login limiter no longer keys on a header the caller
// chooses, and no longer wipes every window at once under pressure; and
// SELF_EDIT_ENABLED=false now closes commit/merge/delete on /api/admin/git
// from the dashboard, with no deploy.
// a.53 says out loud that not everything ATLAS reads is the Owner talking.
// check_inbox fed a stranger's from/subject/snippet into a context holding 25
// live tools - including pc_run, which reaches shell and powershell on their
// PC - and nothing anywhere said that text was not an instruction. Untrusted
// tool output now comes back inside a fence that the content itself cannot
// close, carrying the never-follow-this rule with it (the voice bridge builds
// its own system prompt, so a rule that lived only in ATLAS_IDENTITY would have
// protected typed chat and quietly not protected a spoken one). pc_run is
// checked against a short list of things with no undo. Tool inputs are
// sanitised in one place instead of trusted in 25. And the identity prompt no
// longer STATES the model and version - it is built from them, because it
// said "claude-opus-5" in prose while the env var underneath could say
// anything, and asked live tonight she answered "alpha-25" from memory.
// a.54 is the accessibility pass, and it found that the audit was half wrong
// in ATLAS's favour and half wrong the other way. The voice surface is a DOCK,
// not a modal - so role="dialog" and a focus trap would have been the wrong
// fix applied confidently. What was actually missing: any way out from the
// keyboard (Escape now pauses, Escape again ends), and any announcement of
// state at all. listening/thinking/speaking lived ONLY in the orb's
// animation - invisible to a screen reader, and switched off entirely under
// prefers-reduced-motion, where every decorative flourish stopped politely
// while the one indicator that carried meaning kept moving. The status line
// is now role="status" + aria-live, and under reduced motion the three
// states are told apart by ring thickness instead of movement.
// Also: coreMemories had LIMIT 10 with no ORDER BY, so which ten of the Owner's
// most important memories reached the prompt was Postgres's choice and could
// differ between two identical questions.
// a.55 fixes what verifying a.54 turned up. A live region only announces
// changes that happen while it is ALREADY in the document, and a.54 put
// aria-live on the status pill - which does not exist until voice starts. So
// the region and its first text arrived in the same render and the opening
// state went unannounced: a fix that passes a code review and does nothing.
// The live region is now always mounted and empty when idle. Checking the
// live page for [aria-live] nodes is what caught it.
// Also: asked to run a refused command, ATLAS blamed the helper daemon on the
// PC. The refusal was hers. She now knows the guard is her own.
// a.69 is the first release that reads the voice path instead of trusting
// it. agents.ts and realtime.ts are 1,691 lines between them and no test had
// ever executed one of them - the largest unexamined surface in the project,
// and the one that carries every spoken word. 57 tests now cover the parts
// that can be exercised off a device: the PCM16 codec on both ends of the
// wire, the anti-aliased decimator a.23 wrote after Scribe v2 heard "what is
// on my calendar for tomorrow" as "where is the toilet for more" (the 12 kHz
// rejection is measured now, not asserted in a comment), the timed demotion
// lease from a.20, the voice transcript buffer, and the pause guards. Four
// deliberate mutations of the shipped code were each caught by the suite
// before it was trusted.
// Also: pctile lived TWICE, byte-identical, once in each engine - and the
// entire point of those numbers is that the two engines are scored on the
// same measure. One definition now, exported from realtime.ts, with a test.
// And the two version numbers below can no longer disagree: version.test.ts
// fails the build if package.json, APP_VERSION and VOICE_BUILD drift apart.
// a.70 measures test coverage for the first time. Every rating document so
// far has had to say "411 tests" and then admit that a count of tests is not
// a claim about the code, because nobody had ever measured which lines the
// suite actually executes. The build prints the table now, every time, over
// the whole of src including the files nothing imports. No threshold is set:
// a failing coverage gate rewards tests that raise a number, and the rule
// here is to test the places where a bug is silent.
// a.71 gives the external uptime monitor a door of its own: GET /api/beat,
// public, cheap, and side-effect-free apart from a calendar reconcile behind
// the same 90-second guard the calendar page has used since a.18. The queue
// had named /api/pulse as the target for two sessions. Reading the running
// code says that would have failed twice: proxy.ts admits /api/pulse only
// with the CRON_SECRET bearer, so an anonymous monitor would have reported
// ATLAS down for ever and synced nothing - and if it HAD been public, the daily
// prompts are due-gated on the Central calendar date, so the first ping after
// midnight would have fired the morning brief, and texted it, at 00:05.
// The guard, the shared in-flight promise and the reconcile now live in one
// module instead of inside the events route, because two callers of a
// throttle must not each keep their own copy of it.
// a.72 is the release where S25 stopped being open. Every memory and every
// conversation had rested on Neon's defaults, never verified, and the item had
// capped the project at 7/10 for three sessions - not because it was hard, but
// because it needed a credential no session had. It was run tonight: every table,
// row for row, restored into a scratch database from empty and verified
// table by table with server-computed content digests. Every one identical.
// It did NOT run on scripts/backup.mjs. pg_dump was unusable for two separate
// reasons found by trying: the sandbox has HTTPS egress only, and the server is
// PostgreSQL 18.6 - a pg_dump older than its server refuses to run. Neon's
// SQL-over-HTTPS endpoint has neither problem, so the same backup, with the same
// manifest-and-digest discipline, goes through that instead.
// The rehearsal paid for itself twice. It FAILED first on constraint ordering -
// a foreign key created before the primary key it references - which no amount
// of reading would have found. And the digest was proved rather than trusted:
// NULLing all the embeddings on the restored copy passes the row count and
// fails the digest, which is precisely the fault it exists to catch.
// What is still missing is a schedule. See the backup notes (not included in this copy).
// a.73 tests what a.71 shipped. The 15 gates are project-wide and none of
// them executes /api/beat or the calendar guard, so a.71 went out on a
// type-check and three live probes - which is exactly the gap s42 paid a
// session to learn about. 25 tests now cover both: that the 90-second guard
// holds and is read from the DATABASE rather than module state, that
// concurrent callers share ONE Google round-trip, that a database which
// cannot answer never blocks the sync it is guarding, that /api/beat answers
// 200 even when Google is broken, and that an anonymous caller is told the
// version and nothing else - no account addresses, no event counts, no stack.
// Five deliberate mutations of the shipped code were each caught first.
// a.74 reads and tests the retrieval layer - the module that decides what
// ATLAS knows on every turn, never before read by a test. What can be tested
// off Postgres is what fails silently: toTsQuery (exported for test), whose
// tokenizer either quietly stops finding memories or hands to_tsquery a
// syntax error mid-turn, and the three renderers, whose output goes verbatim
// into the prompt - the a.40 cache split and the a.42 Central-time rule are
// now asserted rather than remembered. Three deliberate mutations, including
// reintroducing the exact a.42 bug, were each caught.
// a.75 is the forced-failover exercise, and it is TEMPORARY - the switch is
// removed in the release after the exercise runs. Failover has been
// unit-tested since a.51 and has never once been observed on production; no
// real outage has exercised it. A request-scoped, temporary-turn-only flag
// now lets a named provider throw a synthetic transient 503 before its real
// call, so the genuine path - retry, backoff, failover, the degraded note,
// the failures metadata - runs for real, on a turn that leaves no trace.
// a.76 removes the a.75 switch, as promised, and records what it saw. The
// exercise ran three times against production on 2026-08-21, on temporary
// turns, and LIVE FAILOVER HAS NOW BEEN OBSERVED - the row that was closed on
// belief is closed on evidence:
//   1. anthropic forced dead -> retried once with backoff (two 503 notes),
//      failed over to openai, which answered; the reply carried the degraded
//      note, was honest that the turn had no tools, and degradedTo=openai
//      rode in the metadata.
//   2. anthropic+openai dead -> four failure notes, xai answered, same
//      honesty.
//   3. all six real brains dead -> twelve failure notes (each brain retried
//      once), AllProvidersFailed, and the outage notice was written INTO the
//      conversation as the reply - the promise that a user message never
//      sits without an answer beside it, kept in the worst case.
// atlas.ts and the chat route return byte-identical to their a.74 state.
// a.77 reads and tests google.ts - with a.74's retrieval work, no file in
// src/lib is untested-and-unread any more. What can be exercised off the wire
// is what fails silently: the OAuth consent URL (offline+consent is the pair
// that mints refresh tokens; losing either kills reconnects weeks later), the
// base64url encoder every outbound email rides on, and the event-time
// handlers. Reading found one parked quirk: the all-day anchor is hard-coded
// at -05:00, exact for Central only during daylight time - in winter an
// all-day event lands at 8 AM, not 9. Pinned by a test, queued, not changed
// blind. Three deliberate mutations were each caught first.
// a.78 - the uptime monitor. The three live sites are probed from the same
// five-minute heartbeat the external pinger already drives (/api/beat),
// history and incidents are kept in two new tables, and the Owner is texted on a
// TRANSITION only - down once, back once. /status shows it. 15 tests,
// four deliberate breakages caught before the suite was trusted.
// a.79 - the Claude spend counter, on /status. Anthropic's Admin API (cost
// and usage reports, behind ANTHROPIC_ADMIN_KEY - only the Owner can mint one)
// gives dollars and tokens per day per model; it does NOT give the prepaid
// balance, so the Owner types that once and ATLAS projects the refill date from the
// last seven complete days' burn. The projection says when its anchor was
// entered, because a projection from a stale anchor is a lie on a schedule.
// 10 tests; three deliberate breakages caught first.
// a.80 - "Ember". The restyle the Owner asked for: warm obsidian instead of
// blue-grey zinc, one ember-orange accent instead of green, every other hue
// desaturated, film grain, a dot grid, a dimpled ember sphere for the voice
// orb, and the desktop sidebar as an icon rail that opens on hover. Done
// almost entirely in globals.css by redefining Tailwind's colour variables
// under @theme, so 1,200+ utility classes changed colour without a single
// page file being edited. Layout, voice path and mobile are untouched on
// purpose. Previewed live on production with a style overlay before it was
// written; approved by the Owner from two screenshots.
// a.81 - the first test that renders a component. jsdom + testing-library
// enter the repo: the primitives in ui.tsx are rendered and their DECISIONS
// asserted - which tone class a pill picks, whether optional slots render,
// the bar-width math (max=0 divides nothing), every timeAgo band including
// the 90-minute edge. Six deliberate mutations were each caught before the
// suite was trusted. jsdom is per-file; the other 32 suites stay on node.
// a.82 - checkup/route.ts (45 kB, the second-worst file) taken apart at its
// seams into src/lib/checkup/ - shared frame, three gate files, the report
// writer - with the HTTP shell left in place. Byte-for-byte moves plus
// export keywords; the 15-gate /check on production is the referee.
// a.83 fixes the spend parser. a.79 read the Admin API's `data[]` as flat
// rows carrying a `date` and an `amount_usd`. Both reports return DAY
// BUCKETS with a nested `results[]`, so every fold produced nothing and the
// panel read $0.00 with configured:true and no error for three sessions. The
// requests were always correct; only the parsing was wrong. The day now comes
// from the bucket's starting_at, cache_read_input_tokens and cache_creation's
// two ephemeral members are read by their real names, and a row carrying none
// of the fields this code knows is SKIPPED rather than folded as a zero - so
// "the API answered and I understood none of it" is now its own visible state
// on /status instead of looking exactly like an idle account.
// a.85 - tokens. Three things, all arithmetic and routing, none on the path
// to the Owner's screen. (1) A fast tier: ANTHROPIC_FAST_MODEL (claude-sonnet-5)
// now runs memory extraction, consolidation, the check brief and the new
// transcript summaries; Opus 5 was doing all of it, including an extraction
// pass after EVERY turn over 12 messages - now 6. (2) The transcript window
// moves in blocks of 10 instead of sliding by 2 every turn, so the cached
// prefix survives ten turns instead of none once a chat is past 20 messages
// (s51 measured cache reads at 29.5% of input; this is most of the gap).
// (3) What leaves the window is folded into a rolling summary in the stable
// half of the prompt, refreshed in the same turn the window moves, so a long
// conversation's per-turn floor is bounded instead of growing without limit.
// Also: tools.ts carried a second, stale copy of the model default
// ("claude-sonnet-4-5"); it now reads the one in providers.ts.
// a.86 - the Owner's five, approved on the evening of the 22nd, plus the weak-point
// pass. (1) Search everything: ⌘K / the magnifier - one box over every
// conversation and every memory, Postgres does the highlighting, a hit opens
// the conversation at that message. (2) Show her hands: every tool call a
// reply makes is recorded beside it (input whole, result as a gist) and shown
// as one collapsed line under the bubble. (3) The voice pill says Listening /
// Thinking / Speaking - or "Backup voice" after a failover - and the engine
// name, the engine comparison and the raw voice log moved behind a Voice
// diagnostics switch in Settings, off by default. (4) ElevenLabs minutes on
// the pill once they are low (20 amber, 10 red), spoken once at five through
// the browser's own voice so the warning cannot depend on the engine that is
// running out. (5) The phone: two of the three caption greys failed WCAG AA
// and are fixed and pinned by a test that reads globals.css; theme-color and
// the manifest now match the Ember page instead of the old blue-grey.
// Weak points: per-call timeouts on every provider (none had one - a vendor
// that never answered held the turn to Vercel's 300s and the failover never
// fired); tool results capped at 40 kB except source files; memory extraction
// and the transcript summary moved AFTER the response with next/server's
// after(), so "done" no longer waits on them; the CSP report sink, the one
// unauthenticated writer, gets a per-IP budget.
// a.88 - the Ledger, part A (build queue item 2A). Two new tables and an
// indexer that reads, read-only, the three places the Owner's decisions were
// recorded and ATLAS could not read as one: the Cowork handoffs on the
// claude.ai project (pushed in through /api/admin/ledger, since the server
// cannot reach claude.ai), the ledgers and changelogs in the project
// folders on the PC (through the helper, fingerprint first, hash second),
// and her own council sessions. One fast-tier call per NEW or CHANGED
// document - an unchanged hash never reaches a model - and every entry
// carries a verbatim quote and a link to the line it came from. Acme's
// ledgers are indexed; nothing under a case is, and the gate is tested.
// The nightly /api/reflect pass now runs the council and PC origins.
// No view yet: that is part B.
// a.89 fixes the PC origin, found by running it: the helper daemon's shell
// has no `node` on its PATH, and its answer is {ok, result:{code, stdout,
// stderr}} - one level deeper than a.88 read. The walk is now find + BSD
// stat, the read is a sentinel + cat, and the unwrapper digs one level down.
// The first live walk after this change listed the three project folders.
// a.90 is what the first real PC run taught. It listed 87 files, read
// eight, and sent all eight to a model - every one a mirror copy of a Project
// doc the doc origin had indexed minutes earlier. Identical bytes under a
// second path now cost nothing (duplicate_of). And a run stops starting new
// documents after 150 s, so a route call returns with what it has instead
// of hitting Vercel's 300 s wall mid-document.
// a.91: the PC budget counts model calls, not files. The second live run
// spent its whole budget of eight on duplicates that cost nothing.
// a.92 - the Ledger view and chair mode (build queue item 2B). /ledger is a
// top-level page: one search box with two gears - plain FTS over the
// extracted records, and Ask ATLAS, where the chair reads every matching
// record (all-token matches first, any-token to fill, which is how "roster
// view spillage" reaches a decision written under other words) and answers
// with dates, reversals and numbered citations. Sources open where they
// live: council entries at /learning, PC files and Project-doc mirror
// copies through the helper's `open` - a file:// href on an https page is
// a dead click, so the button does what the link pretended to. The sidebar
// folded the way the a.87 test planned: Calendar and Messages moved under
// Today (the Owner's call), Ledger took the spot, top level is six. The
// extraction prompt also learned from the first 48-entry spot-check: about
// one entry in eight was session narration filed as a statement, so the
// prompt now names that failure, and the chair is briefed that dates can be
// the document's and that doc/mirror twins are one decision, not two.
// a.93 - the Open on PC button, fixed by clicking it once: no application
// on the PC claims .md, so a plain `open` failed on every ledger file with
// kLSApplicationNotFoundErr. It now falls back to `open -R` - reveal the
// file in File Explorer - which works for anything.
// a.94 - a truncated extraction reply no longer reads as an empty document.
// Re-ingesting the 24 kB queue.md returned "indexed, 0 entries" twice: the
// model's array hit maxTokens mid-item, the parser found no closing bracket
// and returned [], and ingestDocument replaced the source's real entries
// with nothing. The parser now keeps the complete prefix of a cut array,
// and the extraction budget doubles to 8192.
// a.95 - Watch, part A (build queue 3A): watch_sources / watch_items, the
// weekly collector (feeds, gallery link patterns, Open Graph for the rest,
// one fast-tier call for the "why it is notable" lines), POST
// /api/admin/watch, and a due-gate in the daily pulse - Hobby has no weekly
// cron. The view and the digest are 3B.
// a.96 - the first live Watch run died on its first query: drizzle spreads a
// JS array into a tuple, which `= ANY(…::text[])` refuses, and the throw
// inside the fetch pool took every source down with it. inArray now, and a
// source that throws writes its error and the run goes on.
// a.97 - the first real Watch run: 183 items from 23 sources, 175 with a
// picture - and 20 "why" lines. One call for 48 items came back with 20;
// 135 items never reached a model. Lines are now written in batches of 16,
// up to 14 calls a run, and {op:"describe"} backfills what has none.
// a.98 - one "why" call of 16 takes ~26 s; eleven in a row is the 300 s
// route cap, and the first backfill died there. Four calls in flight now,
// and the brief asks for a line for EVERY item (one call of 16 gave 11).
// a.103 - the Skill Forge (build queue item 4). ATLAS reads the Ledger's
// index plus the Owner's own recent chat turns, weekly (due-gated in reflect,
// skipped on digest mornings), and proposes 1-3 candidate skills - each
// with 3+ verbatim quotes as evidence, a one-paragraph case, and a
// complete draft SKILL.md in the house style. The same call audits the
// existing skills (read from the PC-side Claude cache through the
// helper). /forge shows Approve / Edit / Decline; Approve writes the
// .skill zip to Atlas/skill-forge on the PC, texts the Owner, and logs the
// Ledger entry - the install itself is the Owner's one save click, because
// software cannot install a skill (ATLAS-MAP §6) and nothing here pretends
// otherwise. The sidebar folds exactly where the a.99 comment said it
// would: a WORK group (Ledger · Watch · Forge, parent navigates to the
// Ledger), decided by the Owner at the s59 kickoff, top level six. Also rides
// along: the regenerated package-lock.json (E19 - npm ci had refused it
// since @testing-library/react 16.3.2 arrived unpinned).
// a.104 - the first live Forge run answered "considered 0, proposed 0" and
// NOTHING recorded whether the model proposed nothing or the parser
// understood nothing - the exact ambiguity the s50 lesson names
// ("distinguish 'nothing happened' from 'I understood nothing'"). The run
// row now keeps the raw reply (30 kB cap) and a per-item rejection list;
// {op:"last_run"} reads them back. considered now counts rejected items
// too, so a zero really means the model wrote zero.
// a.105 - what a.104's raw reply showed, two defects in one run. Run 2's
// answer BEGAN as perfect JSON, but a draft inside it carried a fenced
// code block, and the parser's fence regex extracted the text BETWEEN the
// backticks - destroying the object before parsing ("no proposals array
// found" on a complete answer). A fence is now stripped only when the
// reply STARTS with one; the same latent defect is fixed in the digest
// and ledger parsers ("a correction that lands in one file is not a
// correction"). And the reply was cut at 8192 tokens ~11 kB in:
// JSON-escaped markdown tokenizes at well under two characters per token,
// so three full drafts never fit. 16384 now, and the prompt says a
// complete pair beats a truncated trio.
// a.106 - Projects part A (build queue item 5A): headless nightly checks
// of all three projects. src/lib/projcheck.ts runs each project's check
// without a browser - ATLAS's real 15-gate board in-process (a session token
// the server mints for itself; fix stays false), Orion's own verify suite
// and git cleanliness through the PC helper, Acme's live door plus
// /api/health's configured flag (and the kernel's CI once ACME_REPO is
// set), and version-marker sanity across the Claude Projects folders -
// exactly one __CURRENT, _CURRENT.md agreeing. Results stored per project
// with severity and evidence in project_checks; /projects grew a health
// strip (one row per project, green/amber/red, expandable gates, Check
// now); nightly = due-gate LAST in the daily pulse, inside whatever is
// left of the route's clock. Part A only reports - repairs are part B.
// a.107 - what the first live pass found (the run-it-once rule, again):
// pnpm exists nowhere on the PC - only ~/Library/pnpm's empty bin and its
// store survive - and node itself lives at ~/.local/node-v24.19.0-darwin-x64
// /bin, a login-shell PATH the helper's non-login shell never sources. The
// Orion verify gate now builds its PATH from the real locations (globbed,
// so a node upgrade keeps working) and runs the verify script under pnpm if
// it ever appears, else npm - the scripts are plain Node either way. The
// sentinel says which runner ran; neither resolving is an honest skip.
// a.108 - what the second live pass found: the npm fallback dies one level
// down, because Orion's verify script itself runs "pnpm run check && pnpm
// test" - and even corepack's pnpm dies the same way, since the child shell
// it spawns has no pnpm on PATH either. The gate now plants a one-line /tmp
// shim (exec corepack pnpm) when corepack exists and pnpm does not, so the
// WHOLE process tree resolves pnpm. With the mechanics fixed, the gate's
// first honest verdict stands: Orion's verify fails on its own defect -
// its check script scandirs a %20-encoded path, so a repo that lives under
// "Claude Projects" (a path with spaces) cannot pass its own suite. That
// finding is Orion's to fix (queue), not this gate's to paper over.
//
// a.109 (s61, build queue item 5B - Projects, part B: the repair policy).
// Part A found; this decides what ATLAS may do about it. projrepair.ts: a
// version-marker split, a legacy __NEWEST, a stale or missing _CURRENT.md
// marker are repaired by ATLAS herself - recorded before, verified after (the
// marker gate is re-read and must come back clean), backed up, written to
// the Ledger, and revertible from /projects. Anything high or critical, or
// on a gate that touches auth, data, deploys, a live repo or Acme, is
// never auto-repaired: a diagnosis row, and - where she has a recipe - a
// proposed patch with an Apply button that runs in a git WORKTREE off the
// live branch (the Owner's checkout untouched), runs the project's own verify
// there, commits on atlas/repair-<slug>, and never merges. The Owner is texted once
// per run when anything waits on them. Nightly right after the checks in
// the pulse; on demand from Check now; {op:"rehearse"} plants a marker
// split on a scratch copy and proves the fix end to end.
//
// a.110 (s61): the first rehearsal found the planted split beside a real
// entry whose un-marked name already existed, and the repair refused the
// rename (never overwrite) but recorded only "failed". The refusal is now
// named in the row, and the rehearsal plants a name that has no twin.
//
// a.111 (s61): the worktree apply staged with `git add -A`. The worktree
// borrows the live tree's node_modules through a symlink, and a repo whose
// .gitignore did not cover it would have committed the link. Only the
// patched paths are staged now. The recipe was proven on a scratch clone:
// patch applied, committed on atlas/repair-check-syntax-path, Orion's own
// verify 1020/1020 in the worktree, and check-syntax passing from a path
// WITH a space (227 files) where the unpatched script crashed.
//
// a.112 (s61b): what the nightly's first real morning found. The pulse's
// cron fired at ~11:19 UTC and four Opus prompts ate the rest of its
// 300 s - step 7 (the 5A checks + 5B repairs) was killed unrun, the board
// stayed on yesterday, and `due` sat true all day. The pass now belongs to
// whichever caller claims the Central day first (project_check_claims,
// INSERT ON CONFLICT - atomic, not the uptime guard's read-then-insert):
// the pulse when it has clock, else the beat's catch-up - due-gated,
// open after 11:05 UTC, waiting for the PC until afternoon, run AFTER
// the beat's response via after() so the monitor's five-field contract is
// untouched. Second find, adjacent: a short-clock pass SKIPS slow gates,
// and the repair engine resolved open rows off any board where their
// finding was absent - so the first degraded night would have erased the
// queued Orion proposal ("resolved: finding no longer present") and
// the Owner's Apply button with it. An open row now resolves only off a board
// where its own gate actually RAN (findingRan; gate ids ride on plans).
//
// a.113 (s62): another household member shares their calendars with them, named the
// way they name their - "Work", "School", "Family", "Appointments" - and the
// sync recorded each event's calendar by display name only. Their "Work" and
// their "Work" were the same string, and the brain's schedule block did not
// carry even that; ATLAS read their day out as the Owner's, in chat, by voice and in
// the morning brief, and could not stop when asked because no row said whose
// it was. Google's accessRole per calendar ("owner" vs writer/reader) is now
// stored (access_role, migration 0007), calendar-owner.ts turns it into one
// verdict (own | shared | public), the brain sees a [SHARED calendar] tag
// plus the rule for it, Today and Calendar show a "shared" chip, and the
// edit/cancel matcher never picks a shared event by title - the Owner's own
// win the match, a shared one is reachable only by id.
//
// a.114 (s62): the council gets its roster. Six brains were coded and two had
// keys; the list of who could sit lived in five places (the registry, the
// Learning page, the consult_council tool, the System page, Settings) and
// two of the defaults had gone stale - xAI no longer serves grok-4 at all,
// so that seat had been a silent error in every round, and OpenAI still
// billed gpt-5.2 but no longer listed it. src/lib/seats.ts is now the one
// list: id, key and model variables, default model, where a key comes from,
// what it costs. providers.ts builds the adapters from it; four new seats
// join (Groq/Llama, Cerebras/Qwen, OpenRouter/any model, Perplexity/the web),
// three of them free to turn on; COUNCIL_SEATS narrows who sits; Settings →
// Brains shows each dark seat its three steps; scripts/add-seat-key.ps1 does
// them in one command. Every model id and price re-read 2026-09-04.
//
// a.115 (s06): the security pass. A four-front audit (privileged surface, SQL,
// the unauthenticated door, XSS/CSP) found the fence sound - the boundary
// holds in production, no injection, no XSS, no leaked secret - and named the
// real gaps. Fixed: the toolguard now refuses fetch-and-execute (download an
// exe then run it, the two-step form the pipe-into-iex rule missed) and the
// download LOLBINs; every /api/admin/* route re-verifies auth in-route
// (assertPrivileged) instead of trusting the edge alone; the bearer checks are
// constant-time; /api/beat gets a per-IP budget; the CSP sink no longer logs
// attacker strings before the origin check; git branch names are URL-encoded.
// New: intrusion alerting - a failed-passcode burst and every successful
// sign-in now push + text + email the Owner (lib/security-alerts.ts), logged to
// atlas_security_events and shown on Settings → Security. And CSP_ENFORCE flips
// the policy from report-only to enforced with no deploy, for when the report
// sink is proven quiet.
//
// a.116 (s06): the accent goes blue. The Owner asked for orange -> blue. The
// token layer (tokens.css) was ALREADY azure at hue 258, but only /finances
// and /settings sit on it; the other eighteen routes still ran the a.80
// Ember palette in globals.css, where Tailwind's "emerald" ramp, --ember-accent,
// --hue-emerald, the wordmark gradient, the header line and the orb were all
// literal orange hex. Every one is rotated to hue 258 in OKLCH with its
// original lightness kept, so no contrast ratio moved and all twenty routes
// now share the one blue the token layer already chose.
//
// a.119: the Sunday brief. The Owner asked for a Sunday-morning brief on their
// past week and what ATLAS saw, then the week ahead. Three pieces. The pulse's
// due-ness moved to lib/cadence.ts and learned weekdays: a cadence naming one
// ("every Sunday") is due only on that Central weekday, once - Hobby has no
// weekly cron, so the daily pulse asks and the weekday pins. lib/weeklybrief.ts
// gathers the FACTS deterministically (their own calendar past 7 / next 7 day by
// day with empty days named, shared calendars under their own heading with the
// rule attached, what was learned, to-dos done and open, automations that ran)
// so the prose cannot invent an event or skip a day; the weekly_digest tool
// (31st) exposes it, so "how did my week go?" works any day. The brief itself
// is a scheduled prompt named "Sunday brief", visible and editable under
// Automations, and the pulse already pushes each run to their phone. Also this
// morning: POST /api/push gained a session-gated { notify } op so ATLAS can
// send them a real message, and the to-do list got its "Clear done" button.
//
// a.120 (s66): the sign-in alert learns who is worth waking them for. s06 told
// the Owner about EVERY successful sign-in, which was right until automation
// started using the same door: read on 2026-09-08, all six successes in the
// live log were `curl/8.21.0` - Claude, smoke-testing after a deploy. Six
// alerts, six false alarms, and an alert that is usually wrong teaches you to
// swipe away the one that matters. Now: a verified script (the automation
// secret, ATLAS_AUTOMATION_SECRET or CRON_SECRET) is logged and silent; a
// browser that has signed in before (a year-long random device cookie, not the
// IP - their phone's IP changes constantly) is logged and silent; a device never
// seen before alerts, once. Outranking all of it, a correct passcode arriving
// within six hours of REAL wrong ones always alerts, script or not - so the
// secret can never buy a quiet break-in. The smoke test's deliberate wrong
// passcode is recorded as `login-probe` and excluded from that count.
// Settings -> Security gained the device list, with Forget. Also fixed here:
// whenLocal() stamped every security alert in America/New_York while they live
// in US/Central - an hour wrong on the one message asking "was this you,
// just now?". Same class as a.42, same fix.
// a.122: public /privacy and /terms. Google's Auth Platform refused to move the
// OAuth app out of Testing without a privacy-policy link and a terms link, and
// Testing expires every refresh token after seven days - the reason the Owner's
// personal calendar and Gmail stopped syncing exactly a week after connecting.
// Both pages are public by exact path in proxy.ts and hold no data.
export const APP_VERSION = "0.9.0-alpha.123";
export const VOICE_BUILD = "v0.9.0a123-s68";
