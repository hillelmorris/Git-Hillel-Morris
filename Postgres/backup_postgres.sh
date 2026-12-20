#!/bin/bash
set -euo pipefail

BACKUP_DIR="/Users/hillelmorris/Library/CloudStorage/GoogleDrive-hillel.morris@gmail.com/My Drive/Computer Related/Relational Database/Backups/postgres"
PG_DUMP="/Applications/Postgres.app/Contents/Versions/latest/bin/pg_dump"
TIMESTAMP=$(date +"%Y-%m-%d_%H%M%S")
OUT_FILE="$BACKUP_DIR/hillelmorris_${TIMESTAMP}.dump"

mkdir -p "$BACKUP_DIR"

"$PG_DUMP" -Fc -h localhost -p 5432 -U hillelmorris -d hillelmorris -f "$OUT_FILE"

# Remove backup files older than 30 days to keep Drive tidy
find "$BACKUP_DIR" -name "hillelmorris_*.dump" -type f -mtime +30 -delete
