#!/usr/bin/env bash
# Fail closed on missing/corrupt archive or mismatched registry index digest.
set -euo pipefail
case "${1:-}" in
  archive) sha256sum -c candidate.sha256 ;;
  digest) [[ "$2" =~ ^[a-f0-9]{64}$ && "$2" == "$3" ]] ;;
  *) exit 2 ;;
esac
