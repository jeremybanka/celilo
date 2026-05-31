#!/usr/bin/env bash
# Build the celilo .deb via nfpm.
#
# Usage:
#   ./packaging/celilo/scripts/build-deb.sh [arm64|amd64]
#
# Env:
#   CELILO_VERSION   Version to pin (default: @celilo/cli's package.json version)
#
# Output:
#   dist/celilo_<version>_<arch>.deb

set -euo pipefail

# ---------- resolve paths ----------
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"     # packaging/celilo
REPO_ROOT="$(cd "$PKG_DIR/../.." && pwd)"   # infra/

# ---------- pick arch ----------
ARCH="${1:-arm64}"
case "$ARCH" in
  arm64|amd64) ;;
  *) echo "build-deb: unknown arch '$ARCH' (want arm64|amd64)" >&2; exit 1 ;;
esac

# ---------- resolve version ----------
if [ -z "${CELILO_VERSION:-}" ]; then
  CELILO_VERSION="$(grep -E '"version":' "$REPO_ROOT/apps/celilo/package.json" \
                    | head -1 | sed -E 's/.*"version":[[:space:]]*"([^"]+)".*/\1/')"
fi
if [ -z "$CELILO_VERSION" ]; then
  echo "build-deb: could not determine version" >&2
  exit 1
fi
echo "build-deb: pinning @celilo/cli@$CELILO_VERSION on arch=$ARCH"

# ---------- prep a staging copy with the version substituted in ----------
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT
cp -a "$PKG_DIR/." "$STAGE_DIR/"
# sed -i.bak for cross-platform (macOS BSD sed wants the extension arg)
sed -i.bak "s/__CELILO_VERSION__/$CELILO_VERSION/g" \
  "$STAGE_DIR/scripts/postinst"
rm -f "$STAGE_DIR/scripts/postinst.bak"

# ---------- run nfpm ----------
mkdir -p "$REPO_ROOT/dist"
cd "$STAGE_DIR"
NFPM_ARCH="$ARCH" CELILO_VERSION="$CELILO_VERSION" \
  nfpm pkg --packager deb \
           --config "$STAGE_DIR/nfpm.yaml" \
           --target "$REPO_ROOT/dist/"

# ---------- report ----------
OUT="$REPO_ROOT/dist/celilo_${CELILO_VERSION}_${ARCH}.deb"
if [ -f "$OUT" ]; then
  echo "build-deb: wrote $OUT ($(du -h "$OUT" | cut -f1))"
else
  echo "build-deb: expected $OUT but it's not there; check nfpm output above" >&2
  exit 1
fi
