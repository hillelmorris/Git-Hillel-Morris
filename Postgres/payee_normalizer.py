from functools import lru_cache
import json
from pathlib import Path
import re

DEFAULT_ALIASES_PATH = Path(__file__).resolve().parent / "payee_aliases.json"


@lru_cache(maxsize=1)
def load_payee_aliases(aliases_path: Path = DEFAULT_ALIASES_PATH) -> dict[str, str]:
    with aliases_path.open("r", encoding="utf-8") as f:
        raw_map = json.load(f)
    return {k.strip(): v.strip() for k, v in raw_map.items()}


def normalize_payee(
    raw_payee: str | None,
    aliases: dict[str, str] | None = None,
) -> str:
    """Trim whitespace, collapse internal runs of spaces, and map to canonical payee."""
    if not raw_payee:
        return ""

    mapping = aliases if aliases is not None else load_payee_aliases()
    collapsed = re.sub(r"\s+", " ", raw_payee.strip())

    # 1. Exact match after trimming/collapsing whitespace
    if collapsed in mapping:
        return mapping[collapsed]

    # 2. Case-insensitive fallback if a variant slips through
    lowered = collapsed.lower()
    for variant, canonical in mapping.items():
        if variant.lower() == lowered:
            return canonical

    return collapsed
    