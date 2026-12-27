-- ============================================================================
-- 02_payee_merge_and_verify.sql
-- Purpose : Remap transactions from old payee_ids to canonical payee_ids,
--           prune orphaned payee rows, and verify no remnants remain.
-- Usage   : Replace the VALUES list in tmp_payee_mapping with your current batch.
-- ============================================================================

CREATE TEMP TABLE IF NOT EXISTS tmp_payee_mapping (
    old_id integer PRIMARY KEY,
    new_id integer NOT NULL
) ON COMMIT PRESERVE ROWS;

TRUNCATE tmp_payee_mapping;

INSERT INTO tmp_payee_mapping (old_id, new_id)
VALUES
    (19, 71), (46, 1146), (175, 115), (415, 145), (419, 4255),
    (470, 9), (872, 40), (946, 4), (1020, 4), (1469, 384),
    (1704, 572), (1744, 4344), (2088, 4344), (2094, 511), (2686, 4344),
    (2693, 591), (2706, 38), (2828, 847), (3023, 111), (3129, 4344),
    (3448, 5127), (3595, 6093), (3895, 3868), (3936, 71), (3996, 7971),
    (4033, 3632), (4136, 55), (4236, 17), (4311, 27), (4317, 27),
    (4530, 6943), (4726, 4344), (4769, 5474), (4809, 488), (4862, 4344),
    (5020, 1988), (5060, 743), (5061, 612), (5184, 743), (5347, 1867),
    (5374, 4344), (5467, 5244), (5478, 5706), (5611, 3618), (5748, 4903),
    (5951, 6370), (6061, 6838), (6455, 4691), (7110, 6306), (7172, 1781),
    (7180, 3990), (7384, 1072), (7414, 3655), (7566, 7741), (7573, 5304),
    (7659, 6712), (8172, 8087);

-- 1. Pre-merge impact check (read-only)
SELECT
    m.old_id,
    p_old.payee_name AS old_name,
    m.new_id,
    p_new.payee_name AS new_name,
    COUNT(t.transaction_id) AS txn_count
FROM tmp_payee_mapping m
JOIN finance.payees p_old ON p_old.payee_id = m.old_id
JOIN finance.payees p_new ON p_new.payee_id = m.new_id
LEFT JOIN finance.transactions t ON t.payee_id = m.old_id
GROUP BY m.old_id, p_old.payee_name, m.new_id, p_new.payee_name
ORDER BY txn_count DESC, m.old_id;

-- 2. Apply remap & delete orphaned old payee rows atomically
BEGIN;

UPDATE finance.transactions t
SET payee_id = m.new_id
FROM tmp_payee_mapping m
WHERE t.payee_id = m.old_id;

DELETE FROM finance.payees p
USING tmp_payee_mapping m
WHERE p.payee_id = m.old_id
  AND NOT EXISTS (
      SELECT 1
      FROM finance.transactions t
      WHERE t.payee_id = p.payee_id
  );

COMMIT;

-- 3. Post-merge verification (should return 0, 0)
SELECT
    (SELECT COUNT(*) FROM finance.transactions t JOIN tmp_payee_mapping m ON t.payee_id = m.old_id) AS remaining_txns,
    (SELECT COUNT(*) FROM finance.payees p       JOIN tmp_payee_mapping m ON p.payee_id = m.old_id) AS remaining_payees;
