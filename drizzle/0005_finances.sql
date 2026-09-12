-- Finances: accounts, a balance history, transactions and holdings.
--
-- Money is bigint cents everywhere. Not numeric: numeric is exact but comes
-- back as a string, and every call site then invents its own parse. Not real:
-- a float total drifts by a cent and nobody can say which row did it.
--
-- Sign is stored, not applied at render: amount_cents is negative for money
-- leaving on EVERY account kind, credit cards included. Storing spend as a
-- positive number means flipping it in the view, and the view gets refunds
-- wrong exactly once before anyone notices the total is off.
--
-- Nothing in here can hold a credential. There is no account number, no
-- routing number, no access token and no institution login, on purpose:
-- linking a real institution is a separate decision with a separate schema.
--
-- Same style as 0001-0004: idempotent, applied by hand, and not journaled
-- (drizzle/meta/_journal.json has only tracked 0000_init since this project
-- started writing its own migrations).

CREATE TABLE IF NOT EXISTS "finance_accounts" (
  "id" serial PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "institution" text NOT NULL DEFAULT '',
  "kind" text NOT NULL,
  "currency" text NOT NULL DEFAULT 'USD',
  "closed_at" timestamp,
  "created_at" timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "finance_accounts_kind_idx" ON "finance_accounts" ("kind");

CREATE TABLE IF NOT EXISTS "account_balances" (
  "id" serial PRIMARY KEY NOT NULL,
  "account_id" integer NOT NULL REFERENCES "finance_accounts" ("id") ON DELETE CASCADE,
  "as_of" date NOT NULL,
  "balance_cents" bigint NOT NULL,
  "created_at" timestamp NOT NULL DEFAULT now()
);

-- One balance per account per day. A re-run of an importer without this
-- doubles the history, and the chart grows a step nobody can explain.
CREATE UNIQUE INDEX IF NOT EXISTS "account_balances_account_date_idx"
  ON "account_balances" ("account_id", "as_of");
CREATE INDEX IF NOT EXISTS "account_balances_as_of_idx" ON "account_balances" ("as_of");

CREATE TABLE IF NOT EXISTS "finance_transactions" (
  "id" serial PRIMARY KEY NOT NULL,
  "account_id" integer NOT NULL REFERENCES "finance_accounts" ("id") ON DELETE CASCADE,
  "posted_at" date NOT NULL,
  "description" text NOT NULL,
  "merchant" text NOT NULL DEFAULT '',
  "category" text NOT NULL DEFAULT 'other',
  "amount_cents" bigint NOT NULL,
  "pending" boolean NOT NULL DEFAULT false,
  "reviewed" boolean NOT NULL DEFAULT false,
  "external_id" text,
  "created_at" timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "finance_tx_account_idx" ON "finance_transactions" ("account_id");
CREATE INDEX IF NOT EXISTS "finance_tx_posted_idx" ON "finance_transactions" ("posted_at");
CREATE INDEX IF NOT EXISTS "finance_tx_category_idx" ON "finance_transactions" ("category");
-- Postgres treats NULLs as distinct in a unique index, so rows with no
-- external id (everything today) do not collide with each other.
CREATE UNIQUE INDEX IF NOT EXISTS "finance_tx_external_idx"
  ON "finance_transactions" ("external_id");

CREATE TABLE IF NOT EXISTS "finance_holdings" (
  "id" serial PRIMARY KEY NOT NULL,
  "account_id" integer NOT NULL REFERENCES "finance_accounts" ("id") ON DELETE CASCADE,
  "symbol" text NOT NULL,
  "name" text NOT NULL DEFAULT '',
  "quantity" numeric(20, 8) NOT NULL,
  "cost_basis_cents" bigint NOT NULL,
  "market_value_cents" bigint NOT NULL,
  "as_of" date NOT NULL,
  "created_at" timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "finance_holdings_account_idx" ON "finance_holdings" ("account_id");
CREATE UNIQUE INDEX IF NOT EXISTS "finance_holdings_account_symbol_date_idx"
  ON "finance_holdings" ("account_id", "symbol", "as_of");
