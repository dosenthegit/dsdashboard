#!/usr/bin/env bash
# Restore an update backup into a NEW directory. It never overwrites a running installation.
#
#   scripts/restore.sh backups/dsdashboard-before-update-YYYYMMDD-HHMMSS.tar.gz [target-directory]
#
# After inspecting the restored files, stop the dashboard and copy .env, site/ and data/ back yourself
# (see docs/UPDATING.md). The archive is verified (SHA-256 when a .sha256 file exists, and a path-safety check)
# before anything is extracted.
set -euo pipefail
umask 077
archive="${1:-}"
[[ -n "$archive" && -f "$archive" ]] || { echo "Usage: $0 <archive.tar.gz> [target-directory]" >&2; exit 2; }
target="${2:-restore-$(date +%Y%m%d-%H%M%S)}"
if [[ -e "$target" ]] && [[ -n "$(ls -A "$target" 2>/dev/null)" ]]; then
  echo "Refusing to restore into non-empty '$target'. Choose a new directory." >&2
  exit 1
fi
if [[ -f "$archive.sha256" ]]; then
  ( cd "$(dirname "$archive")" && sha256sum -c --status "$(basename "$archive").sha256" ) \
    || { echo 'Checksum mismatch: the archive is damaged or was modified.' >&2; exit 1; }
  echo 'Checksum OK'
else
  echo 'Warning: no .sha256 file next to the archive; integrity is not verified.' >&2
fi
tar -tzf "$archive" >/dev/null 2>&1 || { echo 'The archive cannot be read.' >&2; exit 1; }
# Only .env, site/ and data/ are expected; refuse absolute paths and parent-directory traversal.
if tar -tzf "$archive" | grep -Eq '(^/|(^|/)\.\.(/|$))'; then
  echo 'The archive contains unsafe paths. Nothing was extracted.' >&2
  exit 1
fi
if tar -tzf "$archive" | grep -Evq '^(\./)?(\.env|site(/|$)|data(/|$))'; then
  echo 'The archive contains unexpected entries. Nothing was extracted.' >&2
  exit 1
fi
mkdir -p "$target"
tar -xzf "$archive" -C "$target" --no-same-owner
echo "Restored into: $target"
echo 'Next: stop the dashboard, review the files, then copy .env, site/ and data/ into place (docs/UPDATING.md).'
