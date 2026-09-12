-- Council turns learn how long they took, and which round they were in.
--
-- The council's value is being able to see HOW an answer was reached. Until
-- now a seat that took 7.7 seconds and a seat that took 700ms were identical
-- in the record — the measured latencies that drove this app's own timeout
-- budgets lived only in code comments, which is why a 7s budget once misread
-- a healthy provider as a dead one.
--
-- Both columns are NULLABLE and that is deliberate. Every session recorded
-- before this migration genuinely has no timing; defaulting to 0 would claim
-- those seats answered instantly. Absent and zero are different facts, and
-- this table is the evidence base for a scored trial.
--
-- `round` duplicates what older rows encode as a "[round N] " text prefix.
-- The reader prefers the column and falls back to parsing the prefix, so no
-- backfill is required and no old session loses its structure.
--
-- Same style as 0001-0005: idempotent, applied by hand, not journaled.

ALTER TABLE "council_turns" ADD COLUMN IF NOT EXISTS "ms" integer;
ALTER TABLE "council_turns" ADD COLUMN IF NOT EXISTS "round" integer;

-- ── Finance accounts get a natural key ───────────────────────────────
--
-- 0005 gave finance_accounts only a serial primary key. A serial PK can never
-- conflict, so the seed's ON CONFLICT DO NOTHING was unreachable: every run
-- inserted a fresh set of accounts with new ids, and because every child
-- table's unique index is scoped by account_id, their conflict clauses never
-- fired either. Running the seed twice doubled the accounts, the balances,
-- the transactions, the holdings — and net worth. The file's own header
-- claimed it was safe to re-run, which made it worse than an unguarded
-- script: it was a documented guarantee that was false.
--
-- (name, institution) is the natural key. Two accounts at the same
-- institution with the same name are the same account.
CREATE UNIQUE INDEX IF NOT EXISTS "finance_accounts_name_idx"
  ON "finance_accounts" ("name", "institution");
