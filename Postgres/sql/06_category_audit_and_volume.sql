-- ============================================================================
-- 06_category_audit_and_volume.sql
-- Purpose : Ongoing category hierarchy listing and split/dollar volume audit.
-- Safe to run: Read-only.
-- ============================================================================

-- A. Alphabetical / case-folded hierarchy review
SELECT
    category_id,
    full_path,
    level_1,
    level_2,
    level_3,
    is_transfer
FROM finance.categories
ORDER BY LOWER(full_path), category_id;

-- B. Split count and dollar volume per category
SELECT
    c.category_id,
    c.full_path,
    c.is_transfer,
    COUNT(s.split_id)          AS split_count,
    COALESCE(SUM(s.amount), 0) AS total_amount
FROM finance.categories c
LEFT JOIN finance.transaction_splits s
    ON s.category_id = c.category_id
GROUP BY c.category_id, c.full_path, c.is_transfer
ORDER BY split_count DESC, c.full_path;
