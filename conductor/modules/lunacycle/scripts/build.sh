#!/usr/bin/env bash
set -euo pipefail

# Build from the module directory (which contains the app source).
# Conductor runs this script with cwd set to the module's source path.

if [ ! -f package.json ]; then
  echo "Error: No package.json found in $(pwd)" >&2
  echo "The lunacycle module directory must contain the app source." >&2
  exit 1
fi

echo "Installing dependencies..."
pnpm install --frozen-lockfile

echo "Building lunacycle..."
pnpm build

echo "Build complete. Artifacts in dist/"
