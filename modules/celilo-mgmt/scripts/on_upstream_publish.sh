#!/usr/bin/env bash
#
# celilo-mgmt — on_upstream_publish hook.
#
# Fires when a build-bus PublishEvent for @celilo/cli or @celilo/e2e
# lands on the local SQLite event-bus (the hook-dispatcher in the
# `celilo subscribers serve` daemon matches the manifest's rules and
# spawns us via bash). Self-updates the bun global install so the
# operator's `celilo` / `cele2e` binaries point at the just-published
# version, then verifies the new binary works.
#
# Env (provided by the dispatcher — see hook-dispatch.ts):
#   CELILO_EVENT_PAYLOAD         full PublishEvent as JSON
#   CELILO_EVENT_REGISTRY        e.g. "npm"
#   CELILO_EVENT_TAG             e.g. "latest"
#   CELILO_EVENT_PACKAGE_NAME    e.g. "@celilo/cli"
#   CELILO_EVENT_PACKAGE_VERSION e.g. "0.4.0"
#
# Exit codes:
#   0  — update applied + binary verified
#   1  — update failed (operator follows up; auto-rollback comes in
#        Phase 4 once `celilo restore` exists)

set -euo pipefail

# Phase 6 only updates the binary packages — see manifest comment.
# Drop early if the manifest's match rules selected something else
# (defensive; the dispatcher's filter is the primary gate).
case "${CELILO_EVENT_PACKAGE_NAME:-}" in
  @celilo/cli|@celilo/e2e)
    ;;
  *)
    echo "[celilo-mgmt] not a binary package; skipping (got ${CELILO_EVENT_PACKAGE_NAME:-<unset>})"
    exit 0
    ;;
esac

PKG="${CELILO_EVENT_PACKAGE_NAME}"
VERSION="${CELILO_EVENT_PACKAGE_VERSION}"
TAG="${CELILO_EVENT_TAG:-latest}"

echo "──────────────────────────────────────────────"
echo " celilo-mgmt self-update — ${PKG}@${VERSION} (@${TAG})"
echo "──────────────────────────────────────────────"

# Record the version we're about to replace so the operator can roll
# back manually if needed. The bun global package.json's "version"
# field for the package is the source of truth.
GLOBAL_PKG_JSON="${HOME}/.bun/install/global/node_modules/${PKG}/package.json"
if [[ -f "$GLOBAL_PKG_JSON" ]]; then
  BEFORE_VERSION="$(grep -m1 '"version"' "$GLOBAL_PKG_JSON" | sed -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/')"
else
  BEFORE_VERSION="(not installed)"
fi
echo "  installed:  ${BEFORE_VERSION}"
echo "  target:     ${VERSION}"

# Phase 4 of openspec/specs/management-as-module/spec.md ships the backup hook. Until
# then we log the intent so failed updates leave a paper trail.
echo "[celilo-mgmt] (Phase 4) pre-update backup would run here"

# Force-pin to the exact version the publisher just shipped. `bun
# add -g <name>@<version>` rewrites any narrower constraint on the
# global package.json AND fetches + installs the artifact.
if ! bun add -g "${PKG}@${VERSION}"; then
  echo "[celilo-mgmt] ✗ bun add -g failed; not promoting"
  exit 1
fi

# Verify the new binary works. For @celilo/cli we check `celilo
# --version`; for @celilo/e2e we check the cele2e binary version.
# Failure here is the case Phase 4's auto-rollback would handle —
# Phase 6 just exits non-zero so the operator notices.
case "$PKG" in
  @celilo/cli)
    if ! REPORTED="$(celilo --version 2>&1)"; then
      echo "[celilo-mgmt] ✗ celilo --version failed after update"
      echo "  Output:"
      echo "  $REPORTED"
      echo "[celilo-mgmt] manual rollback: bun add -g ${PKG}@${BEFORE_VERSION}"
      exit 1
    fi
    echo "[celilo-mgmt] ✓ celilo reports: ${REPORTED}"
    ;;
  @celilo/e2e)
    if ! REPORTED="$(cele2e --version 2>&1)"; then
      echo "[celilo-mgmt] ✗ cele2e --version failed after update"
      echo "  Output:"
      echo "  $REPORTED"
      echo "[celilo-mgmt] manual rollback: bun add -g ${PKG}@${BEFORE_VERSION}"
      exit 1
    fi
    echo "[celilo-mgmt] ✓ cele2e reports: ${REPORTED}"
    ;;
esac

echo "[celilo-mgmt] ✓ ${PKG} upgraded ${BEFORE_VERSION} → ${VERSION}"
