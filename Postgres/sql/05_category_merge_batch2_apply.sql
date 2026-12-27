-- ============================================================================
-- 05_category_merge_batch2_apply.sql
-- Purpose : Create missing canonical Religious/Auto targets, remap splits,
--           delete orphaned old categories, and verify zero leftovers.
-- ============================================================================

BEGIN;

-- 1. Ensure canonical target categories exist (safe if already present)
INSERT INTO finance.categories (full_path, level_1, level_2, level_3, is_transfer)
VALUES
    ('Religious', 'Religious', NULL, NULL, false),
    ('Religious Expense', 'Religious Expense', NULL, NULL, false),
    ('Religious Supplies', 'Religious Supplies', NULL, NULL, false),
    ('Religious Expense:Bar Mitzvah:Photography', 'Religious Expense', 'Bar Mitzvah', 'Photography', false),
    ('Religious Expense:Bar Mitzvah:Will', 'Religious Expense', 'Bar Mitzvah', 'Will', false),
    ('Auto:Toyota Sienna', 'Auto', 'Toyota Sienna', NULL, false)
ON CONFLICT (full_path) DO NOTHING;

-- 2. Build resolved old_id -> new_id table
CREATE TEMP TABLE IF NOT EXISTS tmp_cat_batch2 (
    old_id integer PRIMARY KEY,
    new_id integer NOT NULL
) ON COMMIT PRESERVE ROWS;

TRUNCATE tmp_cat_batch2;

WITH desired_pairs(old_path, new_path) AS (
    VALUES
        -- Religious spelling fixes
        ('Religous', 'Religious'),
        ('Religous Expense', 'Religious Expense'),
        ('Religous Supplies', 'Religious Supplies'),
        ('Religous Expense:Bar Mitzvah:Photography', 'Religious Expense:Bar Mitzvah:Photography'),
        ('Religous Expense:Bar Mitzvah:WILL', 'Religious Expense:Bar Mitzvah:Will'),
        ('Religous Expense:Bar Mitzvah:Will', 'Religious Expense:Bar Mitzvah:Will'),
        -- Auto typo & year-scoped rollups
        ('Autp:Toyota Sienna', 'Auto:Toyota Sienna'),
        ('Auto:Toyota Sienna 2015:Fuel', 'Auto:Toyota Sienna:Fuel'),
        ('Auto:Toyota Sienna 2025:Fuel', 'Auto:Toyota Sienna:Fuel'),
        ('Auto:Ford Taurus 2015:Fuel', 'Auto:Ford Taurus:Fuel'),
        ('Auto:Ford Taurus 2025:Fuel', 'Auto:Ford Taurus:Fuel'),
        ('Auto:Toyota Sienna 2015:Tolls', 'Auto:Toyota Sienna:Tolls'),
        ('Auto:Toyota Sienna 2025:Tolls', 'Auto:Toyota Sienna:Tolls'),
        ('Auto:Ford Taurus 2015:Parking', 'Auto:Ford Taurus:Parking'),
        ('Auto:Toyota Sienna 2015:Parking', 'Auto:Toyota Sienna:Parking'),
        ('Auto:Toyota Sienna 2025:Parking', 'Auto:Toyota Sienna:Parking')
)
INSERT INTO tmp_cat_batch2 (old_id, new_id)
SELECT DISTINCT c_old.category_id, c_new.category_id
FROM desired_pairs dp
JOIN finance.categories c_old ON c_old.full_path = dp.old_path
JOIN finance.categories c_new ON c_new.full_path = dp.new_path
WHERE c_old.category_id <> c_new.category_id;

-- 3. Remap splits and prune unreferenced old categories
UPDATE finance.transaction_splits s
SET category_id = m.new_id
FROM tmp_cat_batch2 m
WHERE s.category_id = m.old_id;

DELETE FROM finance.categories c
USING tmp_cat_batch2 m
WHERE c.category_id = m.old_id
  AND NOT EXISTS (
      SELECT 1
      FROM finance.transaction_splits s
      WHERE s.category_id = c.category_id
  );

COMMIT;

-- 4. Verify (expected: 0, 0)
SELECT
    (SELECT COUNT(*) FROM finance.transaction_splits s JOIN tmp_cat_batch2 m ON s.category_id = m.old_id) AS remaining_splits,
    (SELECT COUNT(*) FROM finance.categories c         JOIN tmp_cat_batch2 m ON c.category_id = m.old_id) AS remaining_categories;
