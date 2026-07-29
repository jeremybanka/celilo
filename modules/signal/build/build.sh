#!/usr/bin/env bash
#
# Build libsignal's JNI native for linux-aarch64 and package it as a .deb.
#
# WHY THIS EXISTS
#
# signal-cli is pure JVM bytecode and runs anywhere, but it depends on
# libsignal-client — Signal's Rust library with JNI bindings. Upstream ships
# that as a JAR bundling prebuilt natives for linux-x86_64, macOS (both
# arches) and Windows. There is no linux-aarch64 native, so on an ARM box the
# daemon dies at startup with:
#
#   Missing required native library dependency: libsignal-client
#
# The Rust source builds for aarch64 perfectly well — upstream's own
# build_jni.sh maps `aarch64` to the right suffix, and they build that target
# for their SERVER artifact. It just is not in the client JAR. So we build it.
#
# The output is installed as an ordinary system library at
# /usr/lib/libsignal_jni.so and found via java.library.path. The JAR is never
# modified: injecting the native into it also works, but has to be redone on
# every signal-cli upgrade, and a system library is what a package should ship.
#
# USAGE
#   docker build -t libsignal-builder modules/signal/build/
#   docker run --rm -v "$PWD/out:/out" libsignal-builder
#
# Produces /out/libsignal-jni_<version>_arm64.deb
#
set -euo pipefail

# Version pairing is load-bearing: signal-cli refuses to load a native from a
# different libsignal version, and the failure mode looks like the native being
# missing entirely. These two MUST correspond — see the check below, which
# verifies the pairing against the actual signal-cli release rather than
# trusting that whoever edited this file got it right.
SIGNAL_CLI_VERSION="${SIGNAL_CLI_VERSION:-0.14.6}"
LIBSIGNAL_VERSION="${LIBSIGNAL_VERSION:-0.96.3}"
OUT_DIR="${OUT_DIR:-/out}"
WORK_DIR="${WORK_DIR:-/work}"

log() { printf '\n\033[1m▸ %s\033[0m\n' "$*"; }

# ── 1. Verify the version pairing against the real signal-cli release ────────
# Cheap, and it turns a silent runtime failure into a loud build failure.
log "verifying libsignal ${LIBSIGNAL_VERSION} pairs with signal-cli ${SIGNAL_CLI_VERSION}"
cd "${WORK_DIR}"
curl -fsSL "https://github.com/AsamK/signal-cli/releases/download/v${SIGNAL_CLI_VERSION}/signal-cli-${SIGNAL_CLI_VERSION}.tar.gz" \
  -o signal-cli.tar.gz
BUNDLED=$(tar -tzf signal-cli.tar.gz | sed -n 's|.*/lib/libsignal-client-\(.*\)\.jar|\1|p')
if [[ "${BUNDLED}" != "${LIBSIGNAL_VERSION}" ]]; then
  echo "error: signal-cli ${SIGNAL_CLI_VERSION} bundles libsignal-client ${BUNDLED}," >&2
  echo "       but this build targets ${LIBSIGNAL_VERSION}. A mismatched native will" >&2
  echo "       not load, and the error will claim the library is missing entirely." >&2
  echo "       Set LIBSIGNAL_VERSION=${BUNDLED}, or target a different signal-cli." >&2
  exit 1
fi
echo "  ✓ both are ${LIBSIGNAL_VERSION}"

# ── 2. Fetch libsignal at that exact tag ─────────────────────────────────────
log "fetching libsignal v${LIBSIGNAL_VERSION}"
if [[ ! -d libsignal/.git ]]; then
  git clone --quiet --depth 1 --branch "v${LIBSIGNAL_VERSION}" \
    https://github.com/signalapp/libsignal.git libsignal
fi
cd libsignal

# ── 3. Install the toolchain libsignal pins for itself ───────────────────────
TOOLCHAIN=$(cat rust-toolchain)
log "installing Rust ${TOOLCHAIN} (pinned by libsignal)"
if ! command -v cargo >/dev/null 2>&1; then
  curl -fsSL https://sh.rustup.rs -o /tmp/rustup-init.sh
  sh /tmp/rustup-init.sh -y --profile minimal --default-toolchain "${TOOLCHAIN}"
  rm /tmp/rustup-init.sh
fi

# ── 4. Build ─────────────────────────────────────────────────────────────────
# `desktop` builds for the host triple. Run this ON aarch64 — cross-compiling
# is supported by upstream's script but pointless when the fleet is aarch64.
HOST_TRIPLE=$(rustc -vV | sed -n 's|host: ||p')
if [[ "${HOST_TRIPLE}" != aarch64-* ]]; then
  echo "error: host is ${HOST_TRIPLE}; this build must run on aarch64." >&2
  echo "       Cross-compiling works (see upstream build_jni.sh) but is not what" >&2
  echo "       this script does — run it on an aarch64 machine or under an" >&2
  echo "       aarch64 container." >&2
  exit 1
fi

log "building libsignal-jni for ${HOST_TRIPLE} (takes several minutes)"
./java/build_jni.sh desktop

NATIVE="java/client/src/main/resources/libsignal_jni_aarch64.so"
[[ -f "${NATIVE}" ]] || { echo "error: expected ${NATIVE}, not produced" >&2; exit 1; }

# ── 5. Package ───────────────────────────────────────────────────────────────
# The runtime name has no arch suffix: signal-cli falls back to
# System.loadLibrary("signal_jni"), which resolves "libsignal_jni.so".
log "packaging libsignal-jni ${LIBSIGNAL_VERSION} (arm64)"
PKG_DIR=$(mktemp -d)
mkdir -p "${PKG_DIR}/usr/lib" "${PKG_DIR}/DEBIAN"
cp "${NATIVE}" "${PKG_DIR}/usr/lib/libsignal_jni.so"
chmod 644 "${PKG_DIR}/usr/lib/libsignal_jni.so"

cat > "${PKG_DIR}/DEBIAN/control" <<CONTROL
Package: libsignal-jni
Version: ${LIBSIGNAL_VERSION}
Section: libs
Priority: optional
Architecture: arm64
Maintainer: celilo <ops@celilo.computer>
Description: libsignal-client JNI native for linux-aarch64
 Signal's libsignal-client ships prebuilt natives for linux-x86_64, macOS and
 Windows, but not for linux-aarch64 — so signal-cli cannot start on an ARM
 host. This package provides that missing native, built from libsignal
 v${LIBSIGNAL_VERSION} (the version signal-cli ${SIGNAL_CLI_VERSION} bundles).
 .
 Installed as /usr/lib/libsignal_jni.so and picked up via java.library.path;
 the signal-cli JAR is left untouched.
CONTROL

mkdir -p "${OUT_DIR}"
DEB="${OUT_DIR}/libsignal-jni_${LIBSIGNAL_VERSION}_arm64.deb"
dpkg-deb --build --root-owner-group "${PKG_DIR}" "${DEB}" >/dev/null
rm -rf "${PKG_DIR}"

log "done"
ls -la "${DEB}"
