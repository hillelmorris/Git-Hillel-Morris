CREATE OR REPLACE VIEW finance.v_register_rebuilt AS
WITH pivoted_splits AS (
    SELECT
        ts.transaction_id,
        MAX(c.full_path) FILTER (WHERE ts.split_index = 1) AS category1,
        MAX(c.full_path) FILTER (WHERE ts.split_index = 2) AS category2,
        MAX(c.full_path) FILTER (WHERE ts.split_index = 3) AS category3,
        MAX(c.full_path) FILTER (WHERE ts.split_index = 4) AS category4,
        MAX(c.full_path) FILTER (WHERE ts.split_index = 5) AS category5,
        MAX(c.full_path) FILTER (WHERE ts.split_index = 6) AS category6,
        MAX(ts.amount)   FILTER (WHERE ts.split_index = 1) AS amount1,
        MAX(ts.amount)   FILTER (WHERE ts.split_index = 2) AS amount2,
        MAX(ts.amount)   FILTER (WHERE ts.split_index = 3) AS amount3,
        MAX(ts.amount)   FILTER (WHERE ts.split_index = 4) AS amount4,
        MAX(ts.amount)   FILTER (WHERE ts.split_index = 5) AS amount5,
        MAX(ts.amount)   FILTER (WHERE ts.split_index = 6) AS amount6,
        COALESCE(SUM(ts.amount), 0.00)                     AS total_categories
    FROM finance.transaction_splits ts
    LEFT JOIN finance.categories c
        ON c.category_id = ts.category_id
    GROUP BY ts.transaction_id
)
SELECT
    a.account_name,
    t.txn_date,
    t.txn_date_raw,
    p.payee_name,
    t.check_or_method,
    t.debit_amount,
    t.credit_amount,
    t.receipt_status,
    t.memo,
    ps.category1,
    ps.category2,
    ps.category3,
    ps.category4,
    ps.category5,
    ps.category6,
    ps.amount1,
    ps.amount2,
    ps.amount3,
    ps.amount4,
    ps.amount5,
    ps.amount6,
    COALESCE(ps.total_categories, 0.00) AS total_categories,
    t.statement_period,
    t.cleared_type,
    t.reconciled_date,
    t.review_status,
    SUM(COALESCE(t.credit_amount, 0) - COALESCE(t.debit_amount, 0)) OVER (
        PARTITION BY t.account_id
        ORDER BY t.txn_date NULLS LAST, t.transaction_id
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    ) AS running_balance
FROM finance.transactions t
JOIN finance.accounts a
    ON a.account_id = t.account_id
LEFT JOIN finance.payees p
    ON p.payee_id = t.payee_id
LEFT JOIN pivoted_splits ps
    ON ps.transaction_id = t.transaction_id
ORDER BY
    a.account_name,
    t.txn_date NULLS LAST,
    t.transaction_id;
