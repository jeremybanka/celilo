#!/usr/bin/env bash
#
# Development setup for a fresh clone.
#
# The root `bun install` only covers the workspace packages (apps/*, packages/*).
# Each module under modules/*/scripts has its OWN package.json and (gitignored)
# node_modules that the workspace install does NOT touch. Without this step, a
# fresh clone fails ~10 unit tests with:
#     Cannot find module '@celilo/capabilities' from modules/<m>/scripts/<hook>.ts
# because those module hook scripts can't resolve their dependencies.
#
# This installs both. Run it once after cloning: `bun run setup`.
#
set -euo pipefail

cd "$(dirname "$0")/.."

echo "==> Installing workspace dependencies (apps/*, packages/*)"
bun install

echo "==> Installing per-module script dependencies"
for dir in modules/*/scripts; do
  if [ -f "$dir/package.json" ]; then
    echo "  -> $dir"
    (cd "$dir" && bun install)
  fi
done

echo "==> Done. Run the unit suite with: (cd apps/celilo && bun test)"
