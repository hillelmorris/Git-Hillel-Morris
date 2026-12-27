-- ============================================================================
-- 03_txn_duplicate_audit_and_purge.sql
-- Purpose : Detect duplicate transactions by business key, preview & purge
--           ghost re-inserts from a post-normalization ETL run, and verify.
-- ============================================================================

-- 1. Broad business-key duplicate audit (includes legitimate same-day repeats)
SELECT
    account_id,
    txn_date,
    payee_id,
    debit_amount,
    credit_amount,
    memo,
    COUNT(*) AS cnt,
    ARRAY_AGG(transaction_id ORDER BY transaction_id)  AS txn_ids,
    ARRAY_AGG(source_row_hash ORDER BY transaction_id) AS hashes
FROM finance.transactions
GROUP BY account_id, txn_date, payee_id, debit_amount, credit_amount, memo
HAVING COUNT(*) > 1
ORDER BY cnt DESC, txn_date DESC;

-- 2. Preview ghost rows to drop (keeps lowest transaction_id per group;
--    review grp_cnt >= 3 manually so real same-day pairs aren't over-pruned)
WITH ranked AS (
    SELECT
        transaction_id,
        account_id,
        txn_date,
        payee_id,
        debit_amount,
        credit_amount,
        COALESCE(memo, '') AS memo,
        source_row_hash,
        ROW_NUMBER() OVER (
            PARTITION BY account_id, txn_date, payee_id, debit_amount, credit_amount, COALESCE(memo, '')
            ORDER BY transaction_id ASC
        ) AS rn,
        COUNT(*) OVER (
            PARTITION BY account_id, txn_date, payee_id, debit_amount, credit_amount, COALESCE(memo, '')
        ) AS grp_cnt
    FROM finance.transactions
)
SELECT *
FROM ranked
WHERE grp_cnt > 1
  AND rn > 1
  AND transaction_id >= 17707  -- Adjust to first transaction_id of the rerun batch
ORDER BY txn_date DESC, account_id, transaction_id;

-- 3. Purge child splits first, then ghost transaction headers
BEGIN;

CREATE TEMP TABLE IF NOT EXISTS tmp_ghost_txns (
    transaction_id bigint PRIMARY KEY
) ON COMMIT PRESERVE ROWS;

TRUNCATE tmp_ghost_txns;

INSERT INTO tmp_ghost_txns (transaction_id)
SELECT transaction_id
FROM (
    SELECT
        transaction_id,
        ROW_NUMBER() OVER (
            PARTITION BY account_id, txn_date, payee_id, debit_amount, credit_amount, COALESCE(memo, '')
            ORDER BY transaction_id ASC
        ) AS rn,
        COUNT(*) OVER (
            PARTITION BY account_id, txn_date, payee_id, debit_amount, credit_amount, COALESCE(memo, '')
        ) AS grp_cnt
    FROM finance.transactions
) r
WHERE grp_cnt > 1
  AND rn > 1
  AND transaction_id >= 17707;

DELETE FROM finance.transaction_splits s
USING tmp_ghost_txns g
WHERE s.transaction_id = g.transaction_id;

DELETE FROM finance.transactions t
USING tmp_ghost_txns g
WHERE t.transaction_id = g.transaction_id;

COMMIT;

-- 4. Post-purge check (expected: 0)
SELECT COUNT(*) AS remaining_high_id_dupes
FROM (
    SELECT
        transaction_id,
        ROW_NUMBER() OVER (
            PARTITION BY account_id, txn_date, payee_id, debit_amount, credit_amount, COALESCE(memo, '')
            ORDER BY transaction_id ASC
        ) AS rn,
        COUNT(*) OVER (
            PARTITION BY account_id, txn_date, payee_id, debit_amount, credit_amount, COALESCE(memo, '')
        ) AS grp_cnt
    FROM finance.transactions
) r
WHERE grp_cnt > 1
  AND rn > 1
  AND transaction_id >= 17707;
