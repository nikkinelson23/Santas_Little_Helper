#!/usr/bin/env bash
# Restores a backup made by scripts/backup.sh into a database.
# ALWAYS test on a fresh/empty Supabase project first (see docs/BACKUP_AND_RESTORE.md).
#
#   TARGET_DB_URL='postgresql://...' BACKUP_PASSPHRASE='...' bash scripts/restore.sh backups/slh-XXXX.tar.gz.gpg
set -euo pipefail
FILE="${1:?Usage: restore.sh <backup.tar.gz.gpg>}"
: "${TARGET_DB_URL:?Set TARGET_DB_URL to the database to restore INTO}"
: "${BACKUP_PASSPHRASE:?Set BACKUP_PASSPHRASE}"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

gpg --batch --pinentry-mode loopback --passphrase "$BACKUP_PASSPHRASE" --decrypt "$FILE" | tar -C "$WORK" -xzf -
cat "$WORK/MANIFEST.txt"
read -r -p "Restore into $(echo "$TARGET_DB_URL" | sed -E 's#://[^@]+@#://***@#')? Type RESTORE: " ok
[[ "$ok" == "RESTORE" ]] || { echo "Aborted"; exit 1; }

echo "→ Auth users first (app tables reference them)"
pg_restore --dbname="$TARGET_DB_URL" --data-only --disable-triggers "$WORK/auth.dump" || true
echo "→ App schemas"
pg_restore --dbname="$TARGET_DB_URL" --no-owner --no-privileges --clean --if-exists "$WORK/app.dump"
echo "→ Storage index"
pg_restore --dbname="$TARGET_DB_URL" --data-only --disable-triggers "$WORK/storage-meta.dump" || true
if [[ -d "$WORK/files" ]]; then
  echo "Files are in $WORK/files; upload them with: node scripts/restore-storage.mjs $WORK/files (before this shell exits)"
  read -r -p "Press Enter when done…" _
fi
echo "✓ Restore finished. Run supabase/tests/rls_isolation.sql against a local copy to re-verify policies."
