#!/usr/bin/env bash
#
# Build — and optionally publish — the libsignal JNI native for linux-aarch64.
#
# WHY THIS EXISTS
#
# signal-cli depends on libsignal-client, whose published JAR bundles natives
# for linux-x86_64, macOS and Windows but NOT linux-aarch64. On an ARM host the
# daemon dies at startup with "Missing required native library dependency", so
# in an all-ARM fleet the alerting transport has nowhere to run.
#
# Upstream's own build script supports the target — they just do not ship the
# artifact. So we build it, package it as a .deb, and serve it from our own apt
# repo. The signal module's ansible role installs it on aarch64 hosts.
#
# The actual recipe lives with the module, in modules/signal/build/. This script
# is the operator front door: it runs that recipe and handles the upload.
#
#   bun run build:libsignal              build only, into dist/
#   bun run publish:libsignal            build, then upload to the apt repo
#
# See modules/signal/build/README.md for the full runbook, including how to get
# the upload token and how to verify the result.
#
# Superseded eventually by #424, which moves this onto an aarch64 CI runner.
#
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_DIR="${REPO_ROOT}/modules/signal/build"
OUT_DIR="${OUT_DIR:-${REPO_ROOT}/dist/libsignal}"
IMAGE="celilo/libsignal-builder"

# Where a published .deb lands. Overridable for a staging repo.
APT_HOST="${CELILO_APT_HOST:-https://apt.celilo.computer}"

PUBLISH=0
[[ "${1:-}" == "--publish" ]] && PUBLISH=1

bold() { printf '\n\033[1m▸ %s\033[0m\n' "$*"; }
die() { printf '\033[31merror: %s\033[0m\n' "$*" >&2; exit 1; }

# ── Preflight ────────────────────────────────────────────────────────────────
command -v docker >/dev/null 2>&1 || die "docker is required"

# The build MUST run on aarch64. Upstream's build_jni.sh can cross-compile, but
# this script deliberately does not: an emulated build of a 188MB LTO artifact
# is slow enough to look broken, and the fleet is aarch64 anyway.
HOST_ARCH="$(uname -m)"
if [[ "${HOST_ARCH}" != "arm64" && "${HOST_ARCH}" != "aarch64" ]]; then
  die "host is ${HOST_ARCH}; run this on an aarch64 machine.
       x86_64 hosts do not need this native at all — signal-cli uses the one
       already bundled in the libsignal-client JAR."
fi

if (( PUBLISH )); then
  [[ -n "${CELILO_APT_TOKEN:-}" ]] || die "CELILO_APT_TOKEN is not set.
       Get it from the apt-repo module's secret store:
         celilo --remote celilo-api@celilo-mgr module secret get celilo-apt-repo upload_token
       See modules/signal/build/README.md."
fi

# ── Build ────────────────────────────────────────────────────────────────────
bold "building the builder image"
docker build --platform linux/arm64 -q -t "${IMAGE}" "${BUILD_DIR}" >/dev/null

bold "building libsignal (several minutes; cached across runs)"
mkdir -p "${OUT_DIR}"
# Named volumes keep the cargo registry and the libsignal checkout between runs,
# so a version bump costs a compile rather than a full re-fetch.
docker run --rm --platform linux/arm64 \
  -v "${OUT_DIR}:/out" \
  -v "celilo-libsignal-work:/work" \
  -v "celilo-libsignal-cargo:/root/.cargo/registry" \
  "${IMAGE}"

DEB="$(ls -t "${OUT_DIR}"/libsignal-jni_*_arm64.deb 2>/dev/null | head -1)"
[[ -n "${DEB}" ]] || die "no .deb produced in ${OUT_DIR}"

bold "built"
ls -la "${DEB}"

if (( ! PUBLISH )); then
  cat <<EOF

Not published (no --publish). To upload:

  CELILO_APT_TOKEN=... bun run publish:libsignal

Then point the module at it if the version changed:

  celilo module config set signal libsignal_deb_url \\
    ${APT_HOST}/pool/$(basename "${DEB}")

EOF
  exit 0
fi

# ── Publish ──────────────────────────────────────────────────────────────────
bold "publishing to ${APT_HOST}"
HTTP=$(curl -sS -o /tmp/libsignal-publish.out -w '%{http_code}' \
  -X POST "${APT_HOST}/-/publish" \
  -H "Authorization: Bearer ${CELILO_APT_TOKEN}" \
  -H "X-Filename: $(basename "${DEB}")" \
  --data-binary "@${DEB}")

if [[ "${HTTP}" != "200" && "${HTTP}" != "201" ]]; then
  echo "--- response ---" >&2
  cat /tmp/libsignal-publish.out >&2
  die "publish failed (HTTP ${HTTP})"
fi

bold "published"
cat <<EOF

  $(basename "${DEB}") → ${APT_HOST}/pool/

Verify it is actually servable before relying on it — reprepro runs
asynchronously, and a 200 here only means the file was accepted:

  curl -fsI ${APT_HOST}/pool/$(basename "${DEB}") | head -1

If the version changed, update the module and redeploy:

  celilo module config set signal libsignal_deb_url \\
    ${APT_HOST}/pool/$(basename "${DEB}")
  celilo module deploy signal

EOF
