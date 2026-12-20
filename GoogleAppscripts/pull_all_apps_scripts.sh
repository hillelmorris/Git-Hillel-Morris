#!/usr/bin/env bash
set -u

BASE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLASP_BIN="${CLASP_BIN:-$(command -v clasp || true)}"

if [ -z "$CLASP_BIN" ]; then
  echo "ERROR: clasp not found in PATH." >&2
  exit 1
fi

failures=0
pulled=0
skipped=0

shopt -s nullglob
for dir in "$BASE_DIR"/*/; do
  name="$(basename "$dir")"

  if [ ! -f "$dir/.clasp.json" ]; then
    echo "=== Skipping $name (no .clasp.json) ==="
    skipped=$((skipped + 1))
    continue
  fi

  echo "=== Pulling $name ==="
  if (cd "$dir" && "$CLASP_BIN" pull); then
    pulled=$((pulled + 1))
  else
    echo "ERROR: clasp pull failed for $name" >&2
    failures=$((failures + 1))
  fi
done

echo ""
echo "Summary -> pulled: $pulled | skipped: $skipped | failures: $failures"

if [ "$failures" -gt 0 ]; then
  exit 1
fi
