CREATE SCHEMA IF NOT EXISTS raw_ingest;
CREATE SCHEMA IF NOT EXISTS finance;
CREATE SCHEMA IF NOT EXISTS household;
CREATE SCHEMA IF NOT EXISTS personal;
CREATE SCHEMA IF NOT EXISTS analytics;

-- 1. Raw Staging Table (1-to-1 match with CSV columns)
DROP TABLE IF EXISTS raw_ingest.combined_accounts_stage;
CREATE TABLE raw_ingest.combined_accounts_stage (
    row_num                  BIGSERIAL PRIMARY KEY,
    account_name             TEXT,
    txn_date_raw             TEXT,
    payee_raw                TEXT,
    check_or_method          TEXT,
    debit_raw                TEXT,
    credit_raw               TEXT,
    receipt_flag             TEXT,
    memo                     TEXT,
    category1                TEXT, amount1 TEXT,
    category2                TEXT, amount2 TEXT,
    category3                TEXT, amount3 TEXT,
    category4                TEXT, amount4 TEXT,
    category5                TEXT, amount5 TEXT,
    category6                TEXT, amount6 TEXT,
    total_categories_raw     TEXT,
    statement_dates          TEXT,
    cleared_type             TEXT,
    reconciliation_ts_raw    TEXT,
    review_flag              TEXT,
    loaded_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Normalized Dimension Tables
CREATE TABLE IF NOT EXISTS finance.accounts (
    account_id      SERIAL PRIMARY KEY,
    account_name    TEXT UNIQUE NOT NULL,
    account_type    TEXT NOT NULL DEFAULT 'checking',
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS finance.payees (
    payee_id        SERIAL PRIMARY KEY,
    payee_name      TEXT UNIQUE NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS finance.categories (
    category_id     SERIAL PRIMARY KEY,
    full_path       TEXT UNIQUE NOT NULL, -- e.g. '9027 Kedvale:Utilities:Electricity'
    level_1         TEXT NOT NULL,
    level_2         TEXT,
    level_3         TEXT,
    is_transfer     BOOLEAN NOT NULL DEFAULT FALSE
);

-- 3. Normalized Transaction Header Table (1 row per receipt/bank line)
CREATE TABLE IF NOT EXISTS finance.transactions (
    transaction_id          BIGSERIAL PRIMARY KEY,
    account_id              INT NOT NULL REFERENCES finance.accounts(account_id),
    payee_id                INT REFERENCES finance.payees(payee_id),
    txn_date                DATE,
    txn_date_raw            TEXT, -- preserved in case of malformed source dates
    check_or_method         TEXT,
    debit_amount            NUMERIC(12, 2) NOT NULL DEFAULT 0,
    credit_amount           NUMERIC(12, 2) NOT NULL DEFAULT 0,
    signed_amount           NUMERIC(12, 2) NOT NULL, -- + inflow, - outflow
    receipt_status          TEXT,
    memo                    TEXT,
    statement_period        TEXT,
    cleared_type            TEXT,
    reconciled_date         DATE,
    review_status           TEXT,
    source_row_hash         TEXT UNIQUE NOT NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Normalized Split Line-Items Table (1 row per non-empty Category1..6)
CREATE TABLE IF NOT EXISTS finance.transaction_splits (
    split_id        BIGSERIAL PRIMARY KEY,
    transaction_id  BIGINT NOT NULL REFERENCES finance.transactions(transaction_id) ON DELETE CASCADE,
    split_index     SMALLINT NOT NULL CHECK (split_index BETWEEN 1 AND 6),
    category_id     INT REFERENCES finance.categories(category_id),
    amount          NUMERIC(12, 2) NOT NULL,
    UNIQUE (transaction_id, split_index)
);

CREATE INDEX IF NOT EXISTS idx_txn_account_date ON finance.transactions(account_id, txn_date);
CREATE INDEX IF NOT EXISTS idx_splits_category ON finance.transaction_splits(category_id);
CREATE INDEX IF NOT EXISTS idx_splits_txn ON finance.transaction_splits(transaction_id);
