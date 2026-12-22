"""Nightly ETL loader for combined Google Sheets register exports into PostgreSQL.

Workflow:
    1. Locate the newest Combined_Accounts_*.csv export inside Google Drive's
       Registers folder (skipping hidden/AppleDouble, temp, and empty files).
    2. Truncate and reload raw_ingest.combined_accounts_stage as a full snapshot.
    3. Upsert normalized dimensions (accounts, payees, categories).
    4. Insert idempotent transaction headers into finance.transactions using a
       content-based SHA-256 hash + per-run occurrence counter (immune to row
       shifts when rows are inserted/deleted above in Google Sheets).
    5. Unpivot category1..6 / amount1..6 into finance.transaction_splits for
       newly inserted transactions, then print a load summary.
"""

from collections import Counter
import csv
import hashlib
import os
import re
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
import psycopg
import sys

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from payee_normalizer import load_payee_aliases, normalize_payee

PAYEE_ALIASES = load_payee_aliases(SCRIPT_DIR / "payee_aliases.json")

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

# Override via REGISTERS_DIR if the Registers folder lives elsewhere on disk.
REGISTERS_DIR = Path(
    os.environ.get(
        "REGISTERS_DIR",
        "/Users/hillelmorris/Library/CloudStorage/GoogleDrive-hillel.morris@gmail.com/My Drive/Finance/Personal Finances/Registers",
    )
)

AUDIT_DIR = Path(
    os.environ.get(
        "AUDIT_DIR",
        "/Users/hillelmorris/Library/CloudStorage/GoogleDrive-hillel.morris@gmail.com/My Drive/Finance/Personal Finances/Daily Audit",
    )
)

# Local PostgreSQL connection string for the hillelmorris warehouse database.
DB_CONN = "host=localhost port=5432 dbname=hillelmorris user=hillelmorris"

# Expected CSV column count (Account + 24 register columns, excluding Balance).
STAGE_COL_COUNT = 25


# ---------------------------------------------------------------------------
# File discovery & field parsers
# ---------------------------------------------------------------------------

def get_latest_csv(folder: Path, pattern: str = "Combined_Accounts_*.csv") -> Path:
    """Return the most recent non-empty CSV export matching `pattern` in `folder`.

    Uses `(mtime, filename)` so timestamped exports (`YYYY-MM-DD_HHMMSS`) break
    ties deterministically and ignores Drive/macOS metadata or temp stubs.
    """
    if not folder.exists():
        raise FileNotFoundError(f"Registers folder not found: {folder}")

    candidates = [
        p for p in folder.glob(pattern)
        if p.is_file()
        and not p.name.startswith("._")
        and not p.name.endswith(".tmp")
        and p.stat().st_size > 0
    ]
    if not candidates:
        raise FileNotFoundError(f"No matching CSV files ({pattern}) found in: {folder}")

    return max(candidates, key=lambda p: (p.stat().st_mtime, p.name))


def parse_money(val: str | None) -> Decimal | None:
    """Parse a currency string into a 2-decimal `Decimal`, or `None` if blank/invalid."""
    if not val:
        return None
    cleaned = val.strip().replace("$", "").replace(",", "")
    if not cleaned or cleaned in {"-", "#REF!", "N/A"}:
        return None
    try:
        return Decimal(cleaned).quantize(Decimal("0.01"))
    except InvalidOperation:
        return None


def parse_date(val: str | None) -> date | None:
    """Parse `MM/DD/YYYY` dates, repairing common 5-digit year typos before parsing."""
    if not val:
        return None
    s = val.strip()
    m = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{4,5})$", s)
    if m:
        mm, dd, yyyy = m.groups()
        # e.g. 06/19/20263 -> 2026, 06/02/52024 -> 2024
        if len(yyyy) == 5:
            yyyy = yyyy[:4] if yyyy.startswith("20") else yyyy[1:]
        try:
            return datetime.strptime(f"{mm}/{dd}/{yyyy}", "%m/%d/%Y").date()
        except ValueError:
            return None
    return None


def infer_account_type(name: str) -> str:
    """Infer a normalized `finance.accounts.account_type` label from the account name."""
    u = name.upper()
    if "CC" in u:
        return "credit_card"
    if u.endswith(" S") or "SAVINGS" in u:
        return "savings"
    if "LINE" in u:
        return "credit_line"
    if "CASH" in u:
        return "cash"
    return "checking"


def normalize_cat_path(raw: str) -> tuple[str, str, str | None, str | None, bool]:
    """Split a colon-delimited category path into hierarchy levels and transfer flag."""
    parts = [p.strip() for p in raw.split(":") if p.strip()]
    if not parts:
        parts = ["Uncategorized"]
    full_path = ":".join(parts)
    lvl1 = parts[0]
    lvl2 = parts[1] if len(parts) > 1 else None
    lvl3 = ":".join(parts[2:]) if len(parts) > 2 else None
    is_transfer = lvl1.lower().startswith("transfer")
    return full_path, lvl1, lvl2, lvl3, is_transfer


# ---------------------------------------------------------------------------
# ETL execution
# ---------------------------------------------------------------------------

csv_path = get_latest_csv(REGISTERS_DIR)
print(f"Loading latest CSV: {csv_path}")

# Tracks identical transaction signatures within a single run so legitimate
# same-day duplicates (e.g., two $1 waters) still receive distinct hashes.
occ_counts: Counter[str] = Counter()

staged_count = 0
inserted_txns = 0
skipped_txns = 0

with psycopg.connect(DB_CONN) as conn:
    with conn.cursor() as cur:
        # Full snapshot refresh of staging on every run.
        cur.execute("TRUNCATE TABLE raw_ingest.combined_accounts_stage RESTART IDENTITY;")

        with open(csv_path, mode="r", encoding="utf-8-sig", newline="") as f:
            reader = csv.reader(f)
            _header = next(reader, None)  # Consume header row; schema order is fixed.

            for row in reader:
                # Normalize ragged rows to 25 columns to match the staging table.
                padded = (row + [""] * STAGE_COL_COUNT)[:STAGE_COL_COUNT]

                # 1. Stage raw CSV row
                cur.execute(
                    """
                    INSERT INTO raw_ingest.combined_accounts_stage (
                        account_name, txn_date_raw, payee_raw, check_or_method,
                        debit_raw, credit_raw, receipt_flag, memo,
                        category1, amount1, category2, amount2, category3, amount3,
                        category4, amount4, category5, amount5, category6, amount6,
                        total_categories_raw, statement_dates, cleared_type,
                        reconciliation_ts_raw, review_flag
                    ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                    """,
                    padded,
                )
                staged_count += 1

                # 2. Upsert account dimension
                acct = padded[0].strip() or "Unknown Account"
                cur.execute(
                    """
                    INSERT INTO finance.accounts (account_name, account_type)
                    VALUES (%s, %s)
                    ON CONFLICT (account_name) DO NOTHING;
                    """,
                    (acct, infer_account_type(acct)),
                )
                cur.execute("SELECT account_id FROM finance.accounts WHERE account_name = %s;", (acct,))
                account_id = cur.fetchone()[0]

                # 3. Upsert payee dimension (when non-empty)
                payee = normalize_payee(padded[2], PAYEE_ALIASES)
                payee_id = None
                if payee:
                    cur.execute(
                        """
                        INSERT INTO finance.payees (payee_name)
                        VALUES (%s)
                        ON CONFLICT (payee_name) DO NOTHING;
                        """,
                        (payee,),
                    )
                    cur.execute("SELECT payee_id FROM finance.payees WHERE payee_name = %s;", (payee,))
                    payee_id = cur.fetchone()[0]

                # 4. Parse amounts/dates and compute row-shift-safe deduplication hash
                debit = parse_money(padded[4]) or Decimal("0.00")
                credit = parse_money(padded[5]) or Decimal("0.00")
                signed_amount = debit - credit
                txn_date = parse_date(padded[1])
                rec_date = parse_date(padded[23])

                date_clean = padded[1].strip()
                method_clean = padded[3].strip()
                memo_clean = padded[7].strip()
                splits_sig = "|".join(
                    f"{padded[8 + i * 2].strip()}:{parse_money(padded[9 + i * 2]) or Decimal('0.00')}"
                    for i in range(6)
                )
                base_sig = (
                    f"{acct}|{date_clean}|{payee}|{method_clean}|"
                    f"{debit}|{credit}|{memo_clean}|{splits_sig}"
                )
                occ_counts[base_sig] += 1
                row_hash = hashlib.sha256(
                    f"{base_sig}|occ={occ_counts[base_sig]}".encode("utf-8")
                ).hexdigest()

                # 5. Insert transaction header (skip if already present by hash)
                cur.execute(
                    """
                    INSERT INTO finance.transactions (
                        account_id, payee_id, txn_date, txn_date_raw, check_or_method,
                        debit_amount, credit_amount, signed_amount, receipt_status,
                        memo, statement_period, cleared_type, reconciled_date,
                        review_status, source_row_hash
                    ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                    ON CONFLICT (source_row_hash) DO NOTHING
                    RETURNING transaction_id;
                    """,
                    (
                        account_id,
                        payee_id,
                        txn_date,
                        date_clean or None,
                        method_clean or None,
                        debit,
                        credit,
                        signed_amount,
                        padded[6].strip() or None,
                        memo_clean or None,
                        padded[21].strip() or None,
                        padded[22].strip() or None,
                        rec_date,
                        padded[24].strip() or None,
                        row_hash,
                    ),
                )
                inserted = cur.fetchone()
                if not inserted:
                    skipped_txns += 1
                    continue
                inserted_txns += 1
                transaction_id = inserted[0]

                # 6. Unpivot non-empty Category1..6 / Amount1..6 into split rows
                for idx in range(6):
                    raw_cat = padded[8 + idx * 2].strip()
                    raw_amt = parse_money(padded[9 + idx * 2])
                    if not raw_cat and (raw_amt is None or raw_amt == Decimal("0.00")):
                        continue
                    if raw_cat.lower() == "none" and (raw_amt is None or raw_amt == Decimal("0.00")):
                        continue

                    full_path, lvl1, lvl2, lvl3, is_transfer = normalize_cat_path(raw_cat or "Uncategorized")
                    cur.execute(
                        """
                        INSERT INTO finance.categories (full_path, level_1, level_2, level_3, is_transfer)
                        VALUES (%s, %s, %s, %s, %s)
                        ON CONFLICT (full_path) DO NOTHING;
                        """,
                        (full_path, lvl1, lvl2, lvl3, is_transfer),
                    )
                    cur.execute("SELECT category_id FROM finance.categories WHERE full_path = %s;", (full_path,))
                    category_id = cur.fetchone()[0]

                    cur.execute(
                        """
                        INSERT INTO finance.transaction_splits (transaction_id, split_index, category_id, amount)
                        VALUES (%s, %s, %s, %s);
                        """,
                        (transaction_id, idx + 1, category_id, raw_amt or Decimal("0.00")),
                    )

        cur.execute("SELECT COUNT(*) FROM finance.transactions;")
        total_txns = cur.fetchone()[0]

        # 7. Balancing checks: staging vs. warehouse counts & split-sum mismatches
        cur.execute(
            """
            SELECT
                (SELECT COUNT(*) FROM raw_ingest.combined_accounts_stage) AS staged_rows,
                (SELECT COUNT(*) FROM finance.transactions) AS warehouse_txns;
            """
        )
        staged_rows, warehouse_txns = cur.fetchone()
        print(f"Balance counts -> staged: {staged_rows} | warehouse_txns: {warehouse_txns}")

        cur.execute(
            r"""
            WITH cleaned AS (
                SELECT
                    row_num,
                    account_name,
                    txn_date_raw,
                    payee_raw,
                    REGEXP_REPLACE(COALESCE(debit_raw, ''), '[$,\s]', '', 'g') AS d_raw,
                    REGEXP_REPLACE(COALESCE(credit_raw, ''), '[$,\s]', '', 'g') AS c_raw,
                    ARRAY[
                        REGEXP_REPLACE(COALESCE(amount1, ''), '[$,\s]', '', 'g'),
                        REGEXP_REPLACE(COALESCE(amount2, ''), '[$,\s]', '', 'g'),
                        REGEXP_REPLACE(COALESCE(amount3, ''), '[$,\s]', '', 'g'),
                        REGEXP_REPLACE(COALESCE(amount4, ''), '[$,\s]', '', 'g'),
                        REGEXP_REPLACE(COALESCE(amount5, ''), '[$,\s]', '', 'g'),
                        REGEXP_REPLACE(COALESCE(amount6, ''), '[$,\s]', '', 'g')
                    ] AS amts
                FROM raw_ingest.combined_accounts_stage
            ),
            staged_calc AS (
                SELECT
                    row_num,
                    account_name,
                    txn_date_raw,
                    payee_raw,
                    CASE WHEN d_raw ~ '^-?\d+(\.\d+)?$' THEN ABS(d_raw::NUMERIC) ELSE 0 END AS d_abs,
                    CASE WHEN c_raw ~ '^-?\d+(\.\d+)?$' THEN ABS(c_raw::NUMERIC) ELSE 0 END AS c_abs,
                    (
                        SELECT COALESCE(SUM(CASE WHEN a ~ '^-?\d+(\.\d+)?$' THEN a::NUMERIC ELSE 0 END), 0)
                        FROM UNNEST(amts) AS a
                    ) AS splits_total
                FROM cleaned
            )
            SELECT
                row_num,
                account_name,
                txn_date_raw,
                payee_raw,
                d_abs,
                c_abs,
                splits_total
            FROM staged_calc
            WHERE splits_total <> 0
            AND LEAST(ABS(d_abs - ABS(splits_total)), ABS(c_abs - ABS(splits_total))) > 0.01
            ORDER BY row_num;
            """
        )
        mismatches = cur.fetchall()
        if mismatches:
            AUDIT_DIR.mkdir(parents=True, exist_ok=True)
            stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
            audit_path = AUDIT_DIR / f"split_mismatches_{stamp}.csv"

            mismatch_row_nums = [r[0] for r in mismatches]
            cur.execute(
                r"""
                WITH cleaned AS (
                    SELECT
                        row_num, account_name, txn_date_raw, payee_raw, memo,
                        debit_raw, credit_raw,
                        category1, amount1, category2, amount2, category3, amount3,
                        category4, amount4, category5, amount5, category6, amount6,
                        REGEXP_REPLACE(COALESCE(debit_raw, ''), '[$,\s]', '', 'g') AS d_raw,
                        REGEXP_REPLACE(COALESCE(credit_raw, ''), '[$,\s]', '', 'g') AS c_raw,
                        ARRAY[
                            REGEXP_REPLACE(COALESCE(amount1, ''), '[$,\s]', '', 'g'),
                            REGEXP_REPLACE(COALESCE(amount2, ''), '[$,\s]', '', 'g'),
                            REGEXP_REPLACE(COALESCE(amount3, ''), '[$,\s]', '', 'g'),
                            REGEXP_REPLACE(COALESCE(amount4, ''), '[$,\s]', '', 'g'),
                            REGEXP_REPLACE(COALESCE(amount5, ''), '[$,\s]', '', 'g'),
                            REGEXP_REPLACE(COALESCE(amount6, ''), '[$,\s]', '', 'g')
                        ] AS amts
                    FROM raw_ingest.combined_accounts_stage
                    WHERE row_num = ANY(%s)
                )
                SELECT
                    row_num,
                    account_name,
                    txn_date_raw,
                    payee_raw,
                    memo,
                    debit_raw,
                    credit_raw,
                    (
                        SELECT COALESCE(SUM(CASE WHEN a ~ '^-?\d+(\.\d+)?$' THEN a::NUMERIC ELSE 0 END), 0)
                        FROM UNNEST(amts) AS a
                    ) AS splits_total,
                    category1, amount1, category2, amount2, category3, amount3,
                    category4, amount4, category5, amount5, category6, amount6
                FROM cleaned
                ORDER BY account_name, row_num;
                """,
                (mismatch_row_nums,),
            )
            detail_rows = cur.fetchall()
            headers = [desc[0] for desc in cur.description]

            with open(audit_path, mode="w", encoding="utf-8", newline="") as out_f:
                writer = csv.writer(out_f)
                writer.writerow(headers)
                writer.writerows(detail_rows)

            print(f"WARNING: {len(mismatches)} mismatch(es) written to: {audit_path}")
            for row in mismatches[:25]:
                print(" ", row)
            if len(mismatches) > 25:
                print(f"  ... and {len(mismatches) - 25} more.")
        else:
            print("Balance check passed: 0 header vs. split mismatches.")

    conn.commit()
    print(
        f"Load complete. Staged: {staged_count} | "
        f"Inserted: {inserted_txns} | Skipped (duplicates): {skipped_txns} | "
        f"Total finance.transactions: {total_txns}"
    )
