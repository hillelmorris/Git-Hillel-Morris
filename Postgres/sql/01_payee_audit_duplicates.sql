-- ============================================================================
-- 01_payee_audit_duplicates.sql
-- Purpose : Surface candidate duplicate payee records and test alias mappings.
-- Safe to run: Read-only.
-- ============================================================================

-- 1. Fuzzy / token-based duplicate payee discovery
WITH normalized AS (
    SELECT
        payee_id,
        payee_name,
        TRIM(payee_name) AS trimmed_name,
        REGEXP_REPLACE(
            REGEXP_REPLACE(LOWER(TRIM(payee_name)), '[[:punct:]]+', '', 'g'),
            '\s+', ' ', 'g'
        ) AS clean_name
    FROM finance.payees
),
tokens AS (
    SELECT
        payee_id,
        payee_name,
        trimmed_name,
        clean_name,
        STRING_TO_ARRAY(clean_name, ' ') AS words
    FROM normalized
)
SELECT
    a.payee_id   AS id_1,
    a.payee_name AS payee_1,
    b.payee_id   AS id_2,
    b.payee_name AS payee_2,
    CASE
        WHEN a.clean_name = b.clean_name THEN 'exact_clean_match'
        WHEN LENGTH(a.clean_name) >= 4
             AND (b.clean_name LIKE a.clean_name || '%' OR a.clean_name LIKE b.clean_name || '%')
            THEN 'prefix_match'
        ELSE 'token_overlap'
    END AS match_reason
FROM tokens a
JOIN tokens b
    ON a.payee_id < b.payee_id
WHERE
    a.trimmed_name <> b.trimmed_name
    AND (
        a.clean_name = b.clean_name
        OR (
            LENGTH(a.clean_name) >= 4
            AND (b.clean_name LIKE a.clean_name || '%' OR a.clean_name LIKE b.clean_name || '%')
        )
        OR (a.words && b.words AND GREATEST(CARDINALITY(a.words), CARDINALITY(b.words)) >= 2)
    )
ORDER BY
    match_reason,
    a.payee_name;

-- 2. Preview payees that match the canonical alias table (for future audits)
WITH payee_map(variant_norm, canonical_name) AS (
    VALUES
        ('afterpay', 'Afterpay'),
        ('aldi', 'ALDI'),
        ('amazon.de', 'Amazon.de'),
        ('att.org', 'ATT.org'),
        ('auntie annes', E'Auntie Anne\'s'),
        ('cardcash', 'CardCash'),
        ('city of evanston', 'City of Evanston'),
        ('culvers', E'Culver\'s'),
        ('dollartree', 'Dollar Tree'),
        ('dunkin', E'Dunkin\''),
        ('ejs pizza', E'EJ\'s Pizza'),
        ('ejs pizzeria', E'EJ\'s Pizzeria'),
        ('events.org', 'Events.org'),
        ('girls scouts', 'Girl Scouts'),
        ('israel rail modi''in', E'Israel Rail - Modi\'in'),
        ('jakes auto', E'Jake\'s Auto & Tire Service'),
        ('jakes auto and tire', E'Jake\'s Auto & Tire Service'),
        ('jakes auto and tire servic', E'Jake\'s Auto & Tire Service'),
        ('jakes auto and tire service', E'Jake\'s Auto & Tire Service'),
        ('jakes auto and tie', E'Jake\'s Auto & Tire Service'),
        ('jakes auto and fire', E'Jake\'s Auto & Tire Service'),
        ('jets pizza', E'Jet\'s Pizza'),
        ('kenny the cleaners', 'Kenny the Cleaners'),
        ('kenny the kleaners', 'Kenny the Kleaners'),
        ('kohls', E'Kohl\'s'),
        ('little caesars', 'Little Caesars'),
        ('marianos', E'Mariano\'s'),
        ('market place on oakton', 'Market Place on Oakton'),
        ('village market place', 'Village Market Place'),
        ('mcdonalds', E'McDonald\'s'),
        ('mcdonalss', E'McDonald\'s'),
        ('menards', 'Menards'),
        ('mlb.tv', 'MLB.TV'),
        ('no shame on u', 'No Shame On U'),
        ('popeyes', 'Popeyes'),
        ('putt shack', 'Putt Shack'),
        ('rda books', 'RDA Books'),
        ('readers digest', E'Reader\'s Digest'),
        ('rosenblums', E'Rosenblum\'s'),
        ('snk skokie', 'SNK Skokie'),
        ('spothero', 'SpotHero'),
        ('sq mwba', 'SQ *MWBA'),
        ('starbucks', 'Starbucks'),
        ('svaj.org', 'SVAJ.org'),
        ('usb cc 3574', 'USB CC - 3574'),
        ('void', 'Void'),
        ('wal-mart', 'Walmart'),
        ('walmart', 'Walmart'),
        ('walgreens', 'Walgreens'),
        ('whatnot', 'Whatnot'),
        ('william morris', 'William Morris'),
        ('windy city bulls', 'Windy City Bulls'),
        ('wingstop', 'Wingstop'),
        ('zalmans', E'Zalman\'s'),
        ('rochelle zelle', 'Rochelle Zell')
),
normalized_payees AS (
    SELECT
        payee_id,
        payee_name,
        REGEXP_REPLACE(
            REGEXP_REPLACE(LOWER(TRIM(payee_name)), '[[:punct:]]+', '', 'g'),
            '\s+', ' ', 'g'
        ) AS norm_name
    FROM finance.payees
)
SELECT
    np.payee_id       AS old_payee_id,
    np.payee_name     AS old_payee_name,
    canon.payee_id    AS canonical_payee_id,
    canon.payee_name  AS canonical_payee_name
FROM normalized_payees np
JOIN payee_map pm
    ON np.norm_name = REGEXP_REPLACE(
        REGEXP_REPLACE(LOWER(TRIM(pm.variant_norm)), '[[:punct:]]+', '', 'g'),
        '\s+', ' ', 'g'
    )
JOIN finance.payees canon
    ON canon.payee_name = pm.canonical_name
WHERE np.payee_id <> canon.payee_id;
