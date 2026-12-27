-- ============================================================================
-- 04_category_merge_batch1.sql
-- Purpose : Remap unambiguous typo/casing/plural category IDs to canonical IDs,
--           delete orphaned old rows, and verify zero remnants.
-- ============================================================================

CREATE TEMP TABLE IF NOT EXISTS tmp_cat_mapping (
    old_id integer PRIMARY KEY,
    new_id integer NOT NULL
) ON COMMIT PRESERVE ROWS;

TRUNCATE tmp_cat_mapping;

INSERT INTO tmp_cat_mapping (old_id, new_id)
VALUES
    -- Sales Tax -> 3
    (344, 3), (4399, 3), (4351, 3), (1361, 3), (5738, 3),
    -- Groceries -> 5
    (10343, 5), (9503, 5), (4609, 5),
    -- Coupon -> 106, Coupon:Gift Card -> 6629, Coupon:Reward Points -> 11874
    (11866, 106), (4023, 106), (7173, 106), (4852, 106), (1713, 106),
    (6856, 6629),
    (11946, 11874),
    -- Toiletries -> 261
    (7704, 261), (6837, 261), (1682, 261),
    -- Gift Card -> 456
    (11351, 456), (11361, 456), (3780, 456),
    -- Temporary Hold -> 6224
    (5931, 6224), (6822, 6224), (7545, 6224),
    -- Balance Adjustment -> 123
    (55, 123), (215, 123),
    -- 9027 Kedvale
    (10507, 197), (12525, 197),   -- Home Repair
    (8027, 874), (5866, 874),     -- Landscaping
    (11811, 9250),                -- Appliances
    (6126, 2253),                 -- Repair
    -- Auto typos
    (3336, 2049), (2579, 2049),   -- Ford Taurus 2015:Repair
    (6602, 2337),                 -- Ford Taurus 2015:Fuel
    (6060, 5745),                 -- Toyota Sienna 2015:Fuel
    (11855, 2196),                -- Toyota Sienna 2015:Repair
    (6241, 5200),                 -- Toyota Sienna 2015:Tolls
    (5863, 7928), (8996, 7928), (8710, 7928), -- Toyota Sienna:Fuel
    (8712, 8505),                 -- Toyota Sienna:Tolls
    (10337, 71),                  -- Auto:Parking
    (52455, 8921),                -- Auto:Tolls
    (4858, 474),                  -- Auto:Fuel
    -- Haircuts
    (9491, 3204),                 -- Haircut:Hillel
    (7101, 1665), (6735, 1665),   -- Haircut:Will
    -- Medical typos
    (7741, 2684), (5120, 2684),   -- Medical:Hillel
    (7829, 366), (12072, 366),    -- Medical:Hillel:Medicine
    (9622, 5087),                 -- Medical:William:Vision
    -- Subscriptions
    (4505, 2022), (1158, 2022),
    -- Transfer typo (fixes is_transfer false -> true)
    (1487, 829);

-- 1. Preview impact (read-only)
SELECT
    m.old_id,
    c_old.full_path AS old_path,
    m.new_id,
    c_new.full_path AS new_path,
    c_new.is_transfer,
    COUNT(s.split_id) AS split_count
FROM tmp_cat_mapping m
JOIN finance.categories c_old ON c_old.category_id = m.old_id
JOIN finance.categories c_new ON c_new.category_id = m.new_id
LEFT JOIN finance.transaction_splits s ON s.category_id = m.old_id
GROUP BY m.old_id, c_old.full_path, m.new_id, c_new.full_path, c_new.is_transfer
ORDER BY split_count DESC, m.old_id;

-- 2. Apply remap & prune orphaned categories atomically
BEGIN;

UPDATE finance.transaction_splits s
SET category_id = m.new_id
FROM tmp_cat_mapping m
WHERE s.category_id = m.old_id;

DELETE FROM finance.categories c
USING tmp_cat_mapping m
WHERE c.category_id = m.old_id
  AND NOT EXISTS (
      SELECT 1
      FROM finance.transaction_splits s
      WHERE s.category_id = c.category_id
  );

COMMIT;

-- 3. Post-merge verification (expected: 0, 0)
SELECT
    (SELECT COUNT(*) FROM finance.transaction_splits s JOIN tmp_cat_mapping m ON s.category_id = m.old_id) AS remaining_splits,
    (SELECT COUNT(*) FROM finance.categories c         JOIN tmp_cat_mapping m ON c.category_id = m.old_id) AS remaining_categories;
