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
# The ONE exception is a version-packages PR (celilo#642): `sync-consumer-pins`
# writes the pins to the about-to-be-published version before it exists on the
# registry, so every module's install fails on a version only the merge can
# create. In that case — and only when the pin names a version the registry does
# not have AND the workspace holds exactly that version — the dep is installed
# from the workspace, which IS the artifact about to be published. That upholds
# the invariant above rather than weakening it; see scripts/workspace-fallback.ts.
#
# Every module runs even after one fails, so a single break can't mask the rest;
# the failures are re-listed at the end and the exit code is non-zero.
set -uo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

# Any module package.json we rewrite is restored here, even on interrupt — a
# stale `file:` pin left in the tree would be committed by the next careless
# `git add -A`, silently pinning a module to a developer's checkout.
rewritten=()
restore_rewritten() {
  local p
  for p in ${rewritten+"${rewritten[@]}"}; do
    git -C "$root" checkout -- "$p" 2>/dev/null || true
  done
}
trap restore_rewritten EXIT INT TERM

# tsc's JS entry run through bun, NOT node_modules/.bin/tsc: that shim is a
# `#!/usr/bin/env node` script, and the CI runner has no node on purpose (bun
# for everything). Going through bun keeps this working there and locally.
tsc="$root/node_modules/typescript/bin/tsc"

if [ ! -f "$tsc" ]; then
  echo "error: $tsc not found — run \`bun install\` at the repo root first" >&2
  exit 1
fi

failed=()

# Probe the registry ONCE for the whole run, not once per module. Normally this
# is empty and nothing below changes.
unpublished=$(mktemp)
bun "$root/scripts/workspace-fallback.ts" unpublished >"$unpublished" || {
  echo "error: could not determine which workspace packages are unpublished" >&2
  exit 1
}
if [ -s "$unpublished" ]; then
  echo "Workspace packages not yet on the registry — modules pinning these exact"
  echo "versions will be checked against the workspace copy they will bundle:"
  sed 's/\t/ @ /;s/\t/  <- /' "$unpublished" | sed 's/^/  /'
  echo
fi

for pkg in "$root"/modules/*/scripts/package.json; do
  dir=$(dirname "$pkg")
  name=$(basename "$(dirname "$dir")")

  echo "==> $name"

  # Redirect only the deps whose pinned version the registry does not have.
  plan=$(bun "$root/scripts/workspace-fallback.ts" plan "$dir" <"$unpublished")
  if [ -n "$plan" ]; then
    while IFS=$'\t' read -r fb_name fb_version _; do
      [ -n "$fb_name" ] && echo "    $fb_name@$fb_version not published — using the workspace copy"
    done <<<"$plan"
    rewritten+=("$pkg")
    printf '%s\n' "$plan" | bun "$root/scripts/workspace-fallback.ts" rewrite "$dir"
  fi

  install_ok=true
  (cd "$dir" && bun install --silent) || install_ok=false

  # Restore immediately: the rewrite exists only for the install, so tsc and the
  # tests below run against a package.json identical to what is committed.
  if [ -n "$plan" ]; then
    git -C "$root" checkout -- "$pkg"
  fi

  if [ "$install_ok" != true ]; then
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

rm -f "$unpublished"

# Prove we put every rewritten package.json back. A `file:` pin surviving this
# script would point a module at one machine's checkout, and would look like an
# ordinary staged change to the next person running `git add -A`.
if ! git -C "$root" diff --quiet -- 'modules/*/scripts/package.json'; then
  echo
  echo "error: module package.json files were left modified by this script:" >&2
  git -C "$root" diff --name-only -- 'modules/*/scripts/package.json' >&2
  echo "Restore them with: git checkout -- modules/*/scripts/package.json" >&2
  exit 1
fi

echo
if [ ${#failed[@]} -eq 0 ]; then
  echo "All module scripts typecheck and test clean."
  exit 0
fi

echo "${#failed[@]} module(s) failed:"
printf '  - %s\n' "${failed[@]}"
exit 1
