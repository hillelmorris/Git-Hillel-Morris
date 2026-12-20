import csv
import hashlib
import re
from datetime import datetime
from decimal import Decimal, InvalidOperation
import psycopg

CSV_PATH = "/Users/hillelmorris/Library/CloudStorage/GoogleDrive-hillel.morris@gmail.com/My Drive/Combined_Accounts_2026-12-11_144405.csv"
DB_CONN = "host=localhost port=5432 dbname=hillelmorris user=hillelmorris"

def parse_money(val: str | None) -> Decimal | None:
    if not val:
        return None
    cleaned = val.strip().replace("$", "").replace(",", "")
    if not cleaned or cleaned in {"-", "#REF!", "N/A"}:
        return None
    try:
        return Decimal(cleaned).quantize(Decimal("0.01"))
    except InvalidOperation:
        return None

def parse_date(val: str | None):
    if not val:
        return None
    s = val.strip()
    # Fix common 5-digit year typos like 06/19/20263 or 06/02/52024
    m = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{4,5})$", s)
    if m:
        mm, dd, yyyy = m.groups()
        if len(yyyy) == 5:
            yyyy = yyyy[:4] if yyyy.startswith("20") else yyyy[1:]
        try:
            return datetime.strptime(f"{mm}/{dd}/{yyyy}", "%m/%d/%Y").date()
        except ValueError:
            return None
    return None

def infer_account_type(name: str) -> str:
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
    parts = [p.strip() for p in raw.split(":") if p.strip()]
    if not parts:
        parts = ["Uncategorized"]
    full_path = ":".join(parts)
    lvl1 = parts[0]
    lvl2 = parts[1] if len(parts) > 1 else None
    lvl3 = ":".join(parts[2:]) if len(parts) > 2 else None
    is_transfer = lvl1.lower().startswith("transfer")
    return full_path, lvl1, lvl2, lvl3, is_transfer

with psycopg.connect(DB_CONN) as conn:
    with conn.cursor() as cur:
        cur.execute("TRUNCATE TABLE raw_ingest.combined_accounts_stage RESTART IDENTITY;")

        with open(CSV_PATH, mode="r", encoding="utf-8-sig", newline="") as f:
            reader = csv.reader(f)
            header = next(reader)

            for row_idx, row in enumerate(reader, start=2):
                # Pad short rows or trim trailing empty cells to 25 columns
                padded = (row + [""] * 25)[:25]
                cur.execute("""
                    INSERT INTO raw_ingest.combined_accounts_stage (
                        account_name, txn_date_raw, payee_raw, check_or_method,
                        debit_raw, credit_raw, receipt_flag, memo,
                        category1, amount1, category2, amount2, category3, amount3,
                        category4, amount4, category5, amount5, category6, amount6,
                        total_categories_raw, statement_dates, cleared_type,
                        reconciliation_ts_raw, review_flag
                    ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                """, padded)

                acct = padded[0].strip() or "Unknown Account"
                cur.execute("""
                    INSERT INTO finance.accounts (account_name, account_type)
                    VALUES (%s, %s)
                    ON CONFLICT (account_name) DO NOTHING;
                """, (acct, infer_account_type(acct)))
                cur.execute("SELECT account_id FROM finance.accounts WHERE account_name = %s;", (acct,))
                account_id = cur.fetchone()[0]

                payee = padded[2].strip()
                payee_id = None
                if payee:
                    cur.execute("""
                        INSERT INTO finance.payees (payee_name)
                        VALUES (%s)
                        ON CONFLICT (payee_name) DO NOTHING;
                    """, (payee,))
                    cur.execute("SELECT payee_id FROM finance.payees WHERE payee_name = %s;", (payee,))
                    payee_id = cur.fetchone()[0]

                debit = parse_money(padded[4]) or Decimal("0.00")
                credit = parse_money(padded[5]) or Decimal("0.00")
                signed_amount = debit - credit
                txn_date = parse_date(padded[1])
                rec_date = parse_date(padded[23])

                # Include row_idx in hash so legitimate identical same-day rows (e.g., two $1 waters) both load
                hash_payload = f"{row_idx}|{'|'.join(padded[:20])}"
                row_hash = hashlib.sha256(hash_payload.encode("utf-8")).hexdigest()

                cur.execute("""
                    INSERT INTO finance.transactions (
                        account_id, payee_id, txn_date, txn_date_raw, check_or_method,
                        debit_amount, credit_amount, signed_amount, receipt_status,
                        memo, statement_period, cleared_type, reconciled_date,
                        review_status, source_row_hash
                    ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                    ON CONFLICT (source_row_hash) DO NOTHING
                    RETURNING transaction_id;
                """, (
                    account_id, payee_id, txn_date, padded[1].strip() or None,
                    padded[3].strip() or None, debit, credit, signed_amount,
                    padded[6].strip() or None, padded[7].strip() or None,
                    padded[21].strip() or None, padded[22].strip() or None,
                    rec_date, padded[24].strip() or None, row_hash
                ))
                inserted = cur.fetchone()
                if not inserted:
                    continue
                transaction_id = inserted[0]

                # Unpivot Category1..6 / Amount1..6
                for idx in range(6):
                    raw_cat = padded[8 + idx * 2].strip()
                    raw_amt = parse_money(padded[9 + idx * 2])
                    if not raw_cat and (raw_amt is None or raw_amt == Decimal("0.00")):
                        continue
                    if raw_cat.lower() == "none" and (raw_amt is None or raw_amt == Decimal("0.00")):
                        continue

                    full_path, lvl1, lvl2, lvl3, is_transfer = normalize_cat_path(raw_cat or "Uncategorized")
                    cur.execute("""
                        INSERT INTO finance.categories (full_path, level_1, level_2, level_3, is_transfer)
                        VALUES (%s, %s, %s, %s, %s)
                        ON CONFLICT (full_path) DO NOTHING;
                    """, (full_path, lvl1, lvl2, lvl3, is_transfer))
                    cur.execute("SELECT category_id FROM finance.categories WHERE full_path = %s;", (full_path,))
                    category_id = cur.fetchone()[0]

                    cur.execute("""
                        INSERT INTO finance.transaction_splits (transaction_id, split_index, category_id, amount)
                        VALUES (%s, %s, %s, %s);
                    """, (transaction_id, idx + 1, category_id, raw_amt or Decimal("0.00")))

    conn.commit()
    print("Load complete.")
