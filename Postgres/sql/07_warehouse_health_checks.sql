-- ============================================================================
-- 07_warehouse_health_checks.sql
-- Purpose : Post-cleanup QA checks for ghost duplicates, orphaned splits,
--           and transfer-flag consistency.
-- Safe to run: Read-only.
-- ============================================================================

-- 1. Remaining high-ID ghost duplicates (expected: 0)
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

-- 2. Orphaned split check (expected: 0)
SELECT COUNT(*) AS orphan_splits
FROM finance.transaction_splits s
LEFT JOIN finance.transactions t ON t.transaction_id = s.transaction_id
WHERE t.transaction_id IS NULL;

-- 3. Transfer-flag check on Transfer:* paths (expected: 0)
SELECT category_id, full_path, is_transfer
FROM finance.categories
WHERE full_path ILIKE 'transfer:%'
  AND is_transfer IS DISTINCT FROM true;
