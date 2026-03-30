#!/usr/bin/env bash
set -euo pipefail

# LUNACYCLE_SOURCE_DIR should be set by conductor to the lunacycle source repo
if [ -z "${LUNACYCLE_SOURCE_DIR:-}" ]; then
  echo "Error: LUNACYCLE_SOURCE_DIR not set" >&2
  exit 1
fi

cd "${LUNACYCLE_SOURCE_DIR}"

echo "Installing dependencies..."
pnpm install --frozen-lockfile

echo "Building lunacycle..."
pnpm build

echo "Build complete. Artifacts in dist/"
