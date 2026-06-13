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

# ---------- resolve versions ----------
# Two DISTINCT values — conflating them produced an invalid deb version "alpha"
# (Debian versions must start with a digit; reprepro rejects "alpha"):
#   NPM_SPEC    — what the postinst installs: `bun add @celilo/cli@$NPM_SPEC`.
#                 During alpha iteration (feedback_alpha_publishes) this is the
#                 `alpha` dist-tag, so the box AND the e2e registry sim resolve
#                 the latest alpha. Pass CELILO_VERSION=<x.y.z> to pin exactly.
#   DEB_VERSION — the Debian package version (must start with a digit). For a
#                 tag spec we use apps/celilo's release base (e.g. 0.4.0); for a
#                 concrete spec we Debian-ify it (npm's '-alpha.N' → '~alpha.N',
#                 so apt orders the prerelease before the release).
NPM_SPEC="${CELILO_VERSION:-alpha}"
case "$NPM_SPEC" in
  [0-9]*) DEB_VERSION="${NPM_SPEC//-/\~}" ;;
  *)
    DEB_VERSION="$(grep -E '"version":' "$REPO_ROOT/apps/celilo/package.json" \
                   | head -1 | sed -E 's/.*"version":[[:space:]]*"([^"]+)".*/\1/')"
    ;;
esac
if [ -z "$DEB_VERSION" ]; then
  echo "build-deb: could not determine deb version" >&2
  exit 1
fi
# Optional Debian packaging revision. Bump it to republish the SAME upstream
# version with different package CONTENTS (e.g. a changed npm pin): reprepro
# rejects a re-include of an already-served version, and `0.4.0-1` > `0.4.0`
# in apt ordering, so the new deb supersedes the old. The revision is a real
# Debian packaging revision (`0.4.0-1`), which works because nfpm.yaml sets
# `version_schema: none` — nfpm uses this string verbatim instead of running it
# through a semver parser (which has no notion of post-release revisions and
# would mangle `-1` into a `~1` prerelease). Example:
#   CELILO_VERSION=0.4.0 CELILO_DEB_REVISION=1  →  deb 0.4.0-1, pins npm 0.4.0.
DEB_REVISION="${CELILO_DEB_REVISION:-}"
# Optional Debian epoch (CELILO_EPOCH). Needed to supersede a previously-published
# version that used a WRONG scheme — e.g. an early `.deb` versioned `0.5.0-alpha.1`
# (dash = Debian revision → sorts ABOVE `0.5.0`), which the correct `0.5.0~alpha.2`
# (tilde = prerelease → sorts BELOW `0.5.0`) cannot otherwise supersede. An epoch
# (`1:0.5.0~alpha.2`) sorts above any epoch-0 version. Debian convention: the epoch
# lives in the control Version but NOT in the .deb filename.
DEB_EPOCH="${CELILO_EPOCH:-}"
FILE_DEB_VERSION="${DEB_VERSION}${DEB_REVISION:+-${DEB_REVISION}}"
FULL_DEB_VERSION="${DEB_EPOCH:+${DEB_EPOCH}:}${FILE_DEB_VERSION}"
echo "build-deb: deb version $FULL_DEB_VERSION; postinst installs @celilo/cli@$NPM_SPEC (arch=$ARCH)"

# ---------- prep a staging copy with the version substituted in ----------
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT
cp -a "$PKG_DIR/." "$STAGE_DIR/"
# sed -i.bak for cross-platform (macOS BSD sed wants the extension arg)
sed -i.bak "s/__CELILO_VERSION__/$NPM_SPEC/g" \
  "$STAGE_DIR/scripts/postinst"
rm -f "$STAGE_DIR/scripts/postinst.bak"

# ---------- run nfpm ----------
mkdir -p "$REPO_ROOT/dist"
cd "$STAGE_DIR"
NFPM_ARCH="$ARCH" CELILO_VERSION="$FULL_DEB_VERSION" \
  nfpm pkg --packager deb \
           --config "$STAGE_DIR/nfpm.yaml" \
           --target "$REPO_ROOT/dist/"

# ---------- report ----------
OUT="$REPO_ROOT/dist/celilo_${FULL_DEB_VERSION}_${ARCH}.deb"
if [ -f "$OUT" ]; then
  echo "build-deb: wrote $OUT ($(du -h "$OUT" | cut -f1))"
else
  echo "build-deb: expected $OUT but it's not there; check nfpm output above" >&2
  exit 1
fi
