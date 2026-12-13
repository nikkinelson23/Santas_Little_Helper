#!/usr/bin/env bash
# Off-site backup of the production database (and optionally storage files).
#
# Usage (from your own computer or the nightly GitHub Action):
#   SUPABASE_DB_URL='postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres' \
#   BACKUP_PASSPHRASE='long random passphrase' \
#   bash scripts/backup.sh [output-dir]
#
# Produces <output-dir>/slh-<timestamp>.tar.gz.gpg (AES-256, passphrase-encrypted).
# Needs pg_dump 17 (matching Supabase's Postgres major version) and gpg.
set -euo pipefail

: "${SUPABASE_DB_URL:?Set SUPABASE_DB_URL (Supabase > Connect > Session pooler URI)}"
: "${BACKUP_PASSPHRASE:?Set BACKUP_PASSPHRASE (store it in your password manager)}"
OUT_DIR="${1:-backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT_DIR"

echo "→ Dumping app schemas (structure + data)"
pg_dump "$SUPABASE_DB_URL" --format=custom --no-owner --no-privileges \
  --schema=public --schema=app --file="$WORK/app.dump"

echo "→ Dumping auth users (so user ids still match after a restore)"
pg_dump "$SUPABASE_DB_URL" --format=custom --data-only \
  --table=auth.users --table=auth.identities --file="$WORK/auth.dump"

echo "→ Dumping storage object index"
pg_dump "$SUPABASE_DB_URL" --format=custom --data-only \
  --table=storage.buckets --table=storage.objects --file="$WORK/storage-meta.dump"

if [[ -n "${SUPABASE_URL:-}" && -n "${SUPABASE_SECRET_KEY:-}" ]]; then
  echo "→ Downloading storage files"
  node scripts/backup-storage.mjs "$WORK/files"
fi

cat > "$WORK/MANIFEST.txt" <<MANIFEST
The Merry Little Ledger backup
created_utc=$STAMP
pg_dump=$(pg_dump --version)
restore: see docs/BACKUP_AND_RESTORE.md
MANIFEST

tar -C "$WORK" -czf "$WORK/slh-$STAMP.tar.gz" .
gpg --batch --yes --pinentry-mode loopback --passphrase "$BACKUP_PASSPHRASE" \
  --symmetric --cipher-algo AES256 --output "$OUT_DIR/slh-$STAMP.tar.gz.gpg" "$WORK/slh-$STAMP.tar.gz"
echo "✓ Wrote $OUT_DIR/slh-$STAMP.tar.gz.gpg"
