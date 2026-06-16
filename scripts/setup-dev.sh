#!/usr/bin/env bash
#
# Development setup for a fresh clone.
#
# The root `bun install` covers the workspace globs in package.json:
# apps/*, packages/*, and each module's e2e/, site/, and server/ packages.
#
# modules/*/scripts is DELIBERATELY excluded from the workspace: that
# node_modules tree is bundled verbatim into the shipped `.netapp` as the
# module's hook runtime closure (see apps/celilo/src/module/packaging/
# package-rules.ts). Hoisting it would leave each module's scripts/node_modules
# incomplete and ship a broken package, so we install it per-module here
# instead. Without this step, a fresh clone fails ~10 unit tests with:
#     Cannot find module '@celilo/capabilities' from modules/<m>/scripts/<hook>.ts
# because those module hook scripts can't resolve their dependencies.
#
# Run it once after cloning: `bun run setup`.
#
set -euo pipefail

cd "$(dirname "$0")/.."

echo "==> Installing workspace dependencies (apps/*, packages/*, modules/*/{e2e,site,server})"
bun install

echo "==> Installing per-module script dependencies (scripts/ stays out of the workspace)"
for dir in modules/*/scripts; do
  if [ -f "$dir/package.json" ]; then
    echo "  -> $dir"
    (cd "$dir" && bun install)
  fi
done

echo "==> Done. Run the unit suite with: (cd apps/celilo && bun test)"
