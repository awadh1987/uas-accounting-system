#!/usr/bin/env bash
set -euo pipefail

# Hardened off-site backup sync hook for uas-qat.
# Strictly selects ONLY encrypted .uasbak archives (UASE1 binary header or UASBAK_ENC_V1: prefix/envelope).
# Explicitly skips legacy unencrypted .uasbak files so plaintext dumps never leave the VPS.

BACKUPS_DIR="${UAS_BACKUPS_DIR:-/var/www/uas-qat/backups}"
RCLONE_REMOTE="${UAS_RCLONE_REMOTE:-}"
RSYNC_TARGET="${UAS_OFFSITE_RSYNC_TARGET:-}"

if [ ! -d "$BACKUPS_DIR" ]; then
  echo '{"ok":true,"status":"BACKUPS_DIR_MISSING","encryptedCount":0,"skippedUnencrypted":0}'
  exit 0
fi

STAGE_DIR="$(mktemp -d /tmp/uas-offsite-stage.XXXXXX)"
trap 'rm -rf "$STAGE_DIR"' EXIT
chmod 700 "$STAGE_DIR"

ENCRYPTED_COUNT=0
SKIPPED_UNENCRYPTED=0

is_encrypted_archive() {
  local file="$1"
  python3 - "$file" <<'PY'
import sys, os
p = sys.argv[1]
try:
    with open(p, "rb") as f:
        head = f.read(4096)
except Exception:
    sys.exit(1)
if head.startswith(b"UASE1"):
    sys.exit(0)
if head.startswith(b"UASBAK_ENC_V1:"):
    sys.exit(0)
if b'"UASBAK_ENC_V1:' in head or b'"encrypted": true' in head or b'"encrypted":true' in head:
    sys.exit(0)
sys.exit(1)
PY
}

while IFS= read -r -d '' f; do
  if is_encrypted_archive "$f"; then
    rel="${f#${BACKUPS_DIR}/}"
    dest="${STAGE_DIR}/${rel}"
    mkdir -p "$(dirname "$dest")"
    ln -s "$f" "$dest"
    ENCRYPTED_COUNT=$((ENCRYPTED_COUNT + 1))
  else
    SKIPPED_UNENCRYPTED=$((SKIPPED_UNENCRYPTED + 1))
  fi
done < <(find "$BACKUPS_DIR" -type f -name '*.uasbak' -print0)

if [ -z "$RCLONE_REMOTE" ] && [ -z "$RSYNC_TARGET" ]; then
  echo "{\"ok\":true,\"status\":\"OFFSITE_TARGET_PENDING\",\"encryptedCount\":${ENCRYPTED_COUNT},\"skippedUnencrypted\":${SKIPPED_UNENCRYPTED}}"
  exit 0
fi

if [ "$ENCRYPTED_COUNT" -eq 0 ]; then
  echo "{\"ok\":true,\"status\":\"NO_ENCRYPTED_ARCHIVES\",\"encryptedCount\":0,\"skippedUnencrypted\":${SKIPPED_UNENCRYPTED}}"
  exit 0
fi

if [ -n "$RCLONE_REMOTE" ]; then
  if ! command -v rclone >/dev/null 2>&1; then
    echo '{"ok":false,"status":"RCLONE_NOT_INSTALLED"}'
    exit 1
  fi
  rclone copy --copy-links --checksum --transfers 2 --bwlimit 10M "$STAGE_DIR" "$RCLONE_REMOTE"
  echo "{\"ok\":true,\"status\":\"SYNCED_RCLONE\",\"encryptedCount\":${ENCRYPTED_COUNT},\"skippedUnencrypted\":${SKIPPED_UNENCRYPTED}}"
  exit 0
fi

if [ -n "$RSYNC_TARGET" ]; then
  if ! command -v rsync >/dev/null 2>&1; then
    echo '{"ok":false,"status":"RSYNC_NOT_INSTALLED"}'
    exit 1
  fi
  rsync -aL --checksum -e "ssh -o StrictHostKeyChecking=yes -o BatchMode=yes" "${STAGE_DIR}/" "$RSYNC_TARGET"
  echo "{\"ok\":true,\"status\":\"SYNCED_RSYNC\",\"encryptedCount\":${ENCRYPTED_COUNT},\"skippedUnencrypted\":${SKIPPED_UNENCRYPTED}}"
  exit 0
fi
