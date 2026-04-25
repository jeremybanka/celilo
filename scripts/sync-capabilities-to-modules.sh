#!/usr/bin/env bash
#
# Sync packages/capabilities/src into each module's
# scripts/node_modules/@celilo/capabilities copy. Use this during
# development when you change `packages/capabilities/src/` and need
# every module's unit tests to pick up the new exports.
#
# Does NOT install dependencies — if a module's scripts/ has no
# node_modules yet, run `bun install` there first.

set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
src="$repo_root/packages/capabilities"

if [[ ! -d "$src" ]]; then
  echo "error: $src not found" >&2
  exit 1
fi

for module_dir in "$repo_root"/modules/*/; do
  module="$(basename "$module_dir")"
  [[ "$module" == archive || "$module" == results ]] && continue

  dst="$module_dir/scripts/node_modules/@celilo/capabilities"
  if [[ ! -d "$dst" ]]; then
    echo "skip: $module (no capabilities copy; run \`bun install\` first)"
    continue
  fi

  rm -rf "$dst/src"
  cp -R "$src/src" "$dst/src"
  cp "$src/package.json" "$dst/package.json"
  echo "synced: $module"
done
