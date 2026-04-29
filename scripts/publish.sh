#!/usr/bin/env bash
#
# Publish the celilo workspace packages to npm in dependency order.
#
# Reads each package.json in order, skips versions that are already on
# npm, shows a dry-run for each remaining publish, and asks for
# confirmation before running the real `bun publish`. Stops on any
# failure; safe to re-run after a partial publish (skips already-
# published versions).
#
# Usage: ./scripts/publish.sh

set -euo pipefail

PACKAGES=(
  packages/cli-display
  packages/capabilities
  apps/celilo
  packages/e2e
)

# Run from repo root regardless of caller's cwd.
cd "$(cd "$(dirname "$0")/.." && pwd)"

read_pkg_field() {
  # Reads the first top-level `"<field>": "<value>"` from package.json.
  awk -F'"' "/^[[:space:]]*\"$2\":/{print \$4; exit}" "$1/package.json"
}

if [[ -n "$(git status --porcelain)" ]]; then
  echo "Working tree has uncommitted changes. Commit or stash first."
  echo
  git status --short
  exit 1
fi

echo "Publish plan (in this order):"
echo
for pkg in "${PACKAGES[@]}"; do
  name=$(read_pkg_field "$pkg" name)
  version=$(read_pkg_field "$pkg" version)
  printf "  %-32s %s  (%s)\n" "$name" "$version" "$pkg"
done
echo

read -r -p "Proceed? [y/N] " reply
if [[ ! "$reply" =~ ^[Yy]$ ]]; then
  echo "Aborted."
  exit 0
fi

published=()
skipped=()

for pkg in "${PACKAGES[@]}"; do
  name=$(read_pkg_field "$pkg" name)
  version=$(read_pkg_field "$pkg" version)

  if npm view "$name@$version" version >/dev/null 2>&1; then
    echo
    echo "→ $name@$version already on npm — skipping."
    skipped+=("$name@$version (already published)")
    continue
  fi

  echo
  echo "──────────────────────────────────────────────"
  echo " $name@$version  ($pkg)"
  echo "──────────────────────────────────────────────"
  echo

  ( cd "$pkg" && bun publish --dry-run --access public )

  echo
  read -r -p "Publish $name@$version for real? [y/N] " reply
  if [[ ! "$reply" =~ ^[Yy]$ ]]; then
    echo "Skipped."
    skipped+=("$name@$version (manual skip)")
    continue
  fi

  ( cd "$pkg" && bun publish --access public )
  echo "✓ Published $name@$version"
  published+=("$name@$version")
done

echo
echo "──────────────────────────────────────────────"
echo " Summary"
echo "──────────────────────────────────────────────"
if (( ${#published[@]} )); then
  echo "Published:"
  for x in "${published[@]}"; do echo "  ✓ $x"; done
fi
if (( ${#skipped[@]} )); then
  echo "Skipped:"
  for x in "${skipped[@]}"; do echo "  - $x"; done
fi
if (( ${#published[@]} == 0 && ${#skipped[@]} == 0 )); then
  echo "Nothing to do."
fi
