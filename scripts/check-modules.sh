#!/usr/bin/env bash
#
# Typecheck + unit-test every modules/<id>/scripts/ project.
#
# Each module's scripts/ is a standalone package with its own package.json and
# no committed node_modules, so this installs per module before checking. It
# deliberately resolves @celilo/capabilities from that package.json — the same
# npm-published copy the module bundles and runs on the fleet — rather than
# mapping it back to packages/capabilities. A tsconfig `paths` shortcut would
# make this green against code the module never executes.
#
# Every module runs even after one fails, so a single break can't mask the rest;
# the failures are re-listed at the end and the exit code is non-zero.
set -uo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

# tsc's JS entry run through bun, NOT node_modules/.bin/tsc: that shim is a
# `#!/usr/bin/env node` script, and the CI runner has no node on purpose (bun
# for everything). Going through bun keeps this working there and locally.
tsc="$root/node_modules/typescript/bin/tsc"

if [ ! -f "$tsc" ]; then
  echo "error: $tsc not found — run \`bun install\` at the repo root first" >&2
  exit 1
fi

failed=()

for pkg in "$root"/modules/*/scripts/package.json; do
  dir=$(dirname "$pkg")
  name=$(basename "$(dirname "$dir")")

  echo "==> $name"

  if ! (cd "$dir" && bun install --silent); then
    failed+=("$name (bun install)")
    continue
  fi

  if [ ! -f "$dir/tsconfig.json" ]; then
    failed+=("$name (no scripts/tsconfig.json)")
    continue
  fi

  if ! bun "$tsc" --noEmit -p "$dir"; then
    failed+=("$name (tsc)")
  fi

  # `bun test` exits non-zero when it finds no test files, so only run it when
  # the module actually ships tests. A module without tests is not a failure.
  if compgen -G "$dir/*.test.ts" >/dev/null; then
    if ! (cd "$dir" && bun test); then
      failed+=("$name (bun test)")
    fi
  fi
done

echo
if [ ${#failed[@]} -eq 0 ]; then
  echo "All module scripts typecheck and test clean."
  exit 0
fi

echo "${#failed[@]} module(s) failed:"
printf '  - %s\n' "${failed[@]}"
exit 1
