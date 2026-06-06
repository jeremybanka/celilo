#!/usr/bin/env bash
# Build the celilo-bootstrap meta-package .deb via nfpm.
#
# Usage:
#   bash packaging/celilo-bootstrap/scripts/build-deb.sh
#
# Env:
#   CELILO_VERSION   Version to pin (default: @celilo/cli's package.json version)
#
# Output:
#   dist/celilo-bootstrap_<version>_all.deb
#
# arch is `all` (meta-package, no binaries) — one build, not per-arch.

set -euo pipefail

# ---------- resolve paths ----------
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"     # packaging/celilo-bootstrap
REPO_ROOT="$(cd "$PKG_DIR/../.." && pwd)"   # infra/

# ---------- resolve version ----------
if [ -z "${CELILO_VERSION:-}" ]; then
  CELILO_VERSION="$(grep -E '"version":' "$REPO_ROOT/apps/celilo/package.json" \
                    | head -1 | sed -E 's/.*"version":[[:space:]]*"([^"]+)".*/\1/')"
fi
if [ -z "$CELILO_VERSION" ]; then
  echo "build-deb: could not determine version" >&2
  exit 1
fi
# Optional Debian packaging revision — mirrors packaging/celilo/scripts/build-deb.sh
# (which explains why this is a verbatim deb version, not a semver field; nfpm.yaml
# sets `version_schema: none`). The full version flows through ${CELILO_VERSION}
# into BOTH the meta-package's own version AND its `Depends: celilo (= …)` pin, so
# bootstrap 0.4.0-1 depends on celilo 0.4.0-1. Keep lockstepped with celilo's build.
DEB_REVISION="${CELILO_DEB_REVISION:-}"
FULL_DEB_VERSION="${CELILO_VERSION}${DEB_REVISION:+-${DEB_REVISION}}"
echo "build-deb: celilo-bootstrap $FULL_DEB_VERSION (Depends: celilo = $FULL_DEB_VERSION)"

# ---------- run nfpm ----------
mkdir -p "$REPO_ROOT/dist"
cd "$PKG_DIR"
CELILO_VERSION="$FULL_DEB_VERSION" \
  nfpm pkg --packager deb \
           --config "$PKG_DIR/nfpm.yaml" \
           --target "$REPO_ROOT/dist/"

# ---------- report ----------
OUT="$REPO_ROOT/dist/celilo-bootstrap_${FULL_DEB_VERSION}_all.deb"
if [ -f "$OUT" ]; then
  echo "build-deb: wrote $OUT ($(du -h "$OUT" | cut -f1))"
else
  echo "build-deb: expected $OUT but it's not there; check nfpm output above" >&2
  exit 1
fi
